import { describe, expect, test } from 'vitest';
import type {
    CompletionItem,
    CompletionList,
    TextEdit,
} from 'vscode-languageserver-protocol';
import type { SongContext } from '../protocol';
import { applyEdits } from './lspTestHarness';
import { atCursor } from './cursorText';
import { client, startClient } from './sharedClient';

startClient();

let opened = 0;

/** A song script's URI as the editor escapes it, and as Main does. */
function songUris() {
    const n = opened++;
    return {
        editor: `file:///ws/my%20song-${n}.song.ts`,
        main: `file:///ws/my song-${n}.song.ts`,
    };
}

const CONTEXT: Omit<SongContext, 'songUri'> = {
    nodes: [
        { id: 'n1', labels: [], summary: 'Saved', ts: 1_000 },
        { id: 'n2', labels: [], summary: ['bass', '+pad'], ts: 3_000 },
        { id: 'n3', labels: ['groove'], summary: ['drums'], ts: 2_000 },
    ],
    problems: [],
    scenes: [
        { name: 'drop-10', nodeId: 'n2', summary: ['bass', '+pad'], ts: 0 },
        { name: 'drop-9', nodeId: 'n2', summary: ['bass', '+pad'], ts: 0 },
        { name: 'intro', nodeId: 'n1', summary: 'Saved', ts: 0 },
    ],
    slots: ['bass', 'drums', '$setTempo'],
};

/** The completions at `|` of `marked`, told what `CONTEXT` holds unless `context` is null. */
async function complete(
    marked: string,
    context: Omit<SongContext, 'songUri'> | null = CONTEXT,
) {
    const { position, text } = atCursor(marked);
    const uris = songUris();
    if (context) {
        client.server.updateSongContext({ ...context, songUri: uris.main });
    }
    client.open(uris.editor, text);
    const answer = await client.request<
        CompletionList | CompletionItem[] | null
    >('textDocument/completion', {
        position,
        textDocument: { uri: uris.editor },
    });
    client.close(uris.editor);
    const items = Array.isArray(answer) ? answer : (answer?.items ?? []);
    /** `text` with `label`'s item taken. */
    const take = (label: string) => {
        const item = items.find((found) => found.label === label);
        return item ? applyEdits(text, [item.textEdit as TextEdit]) : null;
    };
    return { items, labels: items.map(({ label }) => label), take };
}

const inArrange = (line: string) =>
    `export async function arrange() {\n    ${line}\n}\n`;

describe('song script completions', () => {
    test('a cue’s string offers the scenes, numbers read as numbers', async () => {
        const { items, labels, take } = await complete(
            inArrange("await cue('dr|', { bars: 8 });"),
        );
        expect(labels).toEqual([
            'drop-9',
            'drop-10',
            'intro',
            'n2',
            'n3',
            'n1',
        ]);
        expect(items[0]).toMatchObject({
            detail: expect.stringContaining('Scene'),
            documentation: {
                value: expect.stringContaining('bass · +pad'),
            },
        });
        expect(take('intro')).toBe(
            inArrange("await cue('intro', { bars: 8 });"),
        );
    });

    test('the history’s nodes follow the scenes, newest first, each by its label or changes and time', async () => {
        const { items, take } = await complete(inArrange("await cue('|');"));
        const ranked = [...items].sort((a, b) =>
            a.sortText!.localeCompare(b.sortText!),
        );
        expect(ranked.map(({ label }) => label)).toEqual([
            'drop-9',
            'drop-10',
            'intro',
            'n2',
            'n3',
            'n1',
        ]);
        const node = (id: string) => items.find(({ label }) => label === id);
        expect(node('n3')).toMatchObject({
            detail: expect.stringMatching(/^groove · /),
            documentation: { value: expect.stringContaining('groove') },
        });
        expect(node('n2')).toMatchObject({
            detail: expect.stringMatching(/^bass · \+pad · /),
        });
        expect(node('n1')?.detail).toMatch(/^Saved · /);
        expect(take('n3')).toBe(inArrange("await cue('n3');"));
        expect(
            (await complete(inArrange("await cue({ bass: '|' });"))).labels,
        ).toContain('n2');
    });

    test('an unclosed string is completed too, and queue takes scenes', async () => {
        expect((await complete(inArrange("await cue('|"))).labels).toContain(
            'intro',
        );
        expect(
            (await complete(inArrange("queue('|', { on: 'nextBar' });")))
                .labels,
        ).toContain('intro');
    });

    test('a per-slot map takes scenes as values and slots as keys', async () => {
        expect(
            (
                await complete(
                    inArrange("await cue({ bass: 'i|' }, { bars: 4 });"),
                )
            ).labels,
        ).toContain('intro');
        const keys = await complete(
            inArrange("await cue({ bass: 'intro', d| }, { bars: 4 });"),
        );
        expect(keys.labels).toEqual(['drums', '$setTempo']);
        expect(keys.take('drums')).toBe(
            inArrange("await cue({ bass: 'intro', drums }, { bars: 4 });"),
        );
        expect(
            (await complete(inArrange('await cue({ | }, { bars: 4 });')))
                .labels,
        ).toEqual(['bass', 'drums', '$setTempo']);
    });

    test('scope takes the patch’s slots', async () => {
        const { labels, take } = await complete(
            "scope('bass', '|');\n\nexport async function arrange() {}\n",
        );
        expect(labels).toEqual(['bass', 'drums', '$setTempo']);
        expect(take('drums')).toBe(
            "scope('bass', 'drums');\n\nexport async function arrange() {}\n",
        );
    });

    test('other places are tsc’s', async () => {
        const { labels } = await complete(
            inArrange("await cue('intro', { b| });"),
        );
        expect(labels).toContain('bars');
        expect(labels).not.toContain('drums');
        expect(
            (await complete(inArrange("const name = 'i|';"))).labels,
        ).not.toContain('intro');
    });

    test('a midi function’s device string offers the MIDI inputs, before Main told the patch’s scenes too', async () => {
        client.server.updateMidiInputs(['Launchpad Mini', 'IAC Bus 1']);
        try {
            const note = await complete(
                "midi.note(36, { device: 'la|' }).onPress(() => {});\n",
                null,
            );
            expect(note.labels).toEqual(['Launchpad Mini', 'IAC Bus 1']);
            expect(note.items[0]).toMatchObject({ detail: 'MIDI input #0' });
            expect(note.take('IAC Bus 1')).toBe(
                "midi.note(36, { device: 'IAC Bus 1' }).onPress(() => {});\n",
            );
            expect(
                (await complete("midi.cc(1, { device: '|' });\n")).labels,
            ).toEqual(['Launchpad Mini', 'IAC Bus 1']);
            expect(
                (await complete("other.note(36, { device: '|' });\n")).labels,
            ).not.toContain('IAC Bus 1');
            expect(
                (await complete("midi.note('|', { device: 'x' });\n")).labels,
            ).not.toContain('IAC Bus 1');
        } finally {
            client.server.updateMidiInputs([]);
        }
    });

    test('before Main tells what the patch has, scenes are not offered', async () => {
        expect(
            (await complete(inArrange("await cue('|');"), null)).labels,
        ).not.toContain('intro');
    });
});
