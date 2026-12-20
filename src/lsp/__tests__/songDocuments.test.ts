import { describe, expect, test } from 'vitest';
import type {
    CompletionItem,
    CompletionList,
    Hover,
    LocationLink,
} from 'vscode-languageserver-protocol';
import { parseDocsPageUri } from '../../shared/dsl/docsIndex';
import { allExamples } from '../../shared/dsl/referenceDocs';
import { SONG_API, SONG_ARRANGE } from '../../shared/song/songApi';
import { SONG_MIDI_API } from '../../shared/song/songMidiApi';
import { GUIDE_SOURCES } from '../../renderer/docs/guide/guideSources';
import { atCursor } from './cursorText';
import { client, startClient } from './sharedClient';

startClient();

let opened = 0;
const songUri = () => `file:///ws/song-${opened++}.song.ts`;

const SONG = `scope('bass');

export async function arrange() {
    await cue('intro', { bars: 8 });
    queue({ bass: 'drop' }, { on: 'nextBar' });
}
`;

async function diagnosticsOf(text: string) {
    const uri = songUri();
    client.open(uri, text);
    const found = await client.diagnostics(uri);
    client.close(uri);
    return found.map(({ message, range }) => ({
        line: range.start.line + 1,
        message,
    }));
}

async function ask<T>(method: string, marked: string): Promise<T> {
    const { position, text } = atCursor(marked);
    const uri = songUri();
    client.open(uri, text);
    const answer = await client.request<T>(`textDocument/${method}`, {
        position,
        textDocument: { uri },
    });
    client.close(uri);
    return answer;
}

const labels = (answer: CompletionList | CompletionItem[] | null) =>
    (Array.isArray(answer) ? answer : (answer?.items ?? [])).map(
        ({ label }) => label,
    );

describe('song scripts in the language server', () => {
    test('a script that uses the song API as declared has no problems', async () => {
        expect(await diagnosticsOf(SONG)).toEqual([]);
    });

    test('every example of the song API checks clean', async () => {
        for (const fn of [SONG_ARRANGE, ...SONG_API, ...SONG_MIDI_API]) {
            for (const { code, title } of allExamples(fn.docs)) {
                expect(await diagnosticsOf(code), title).toEqual([]);
            }
        }
    });

    test('every song script of the guide’s Song chapter checks clean', async () => {
        const blocks = [
            ...GUIDE_SOURCES.song.matchAll(/```ts\n([^]*?)```/g),
        ].map(([, code]) => code);
        expect(blocks.join()).toContain('midi.note');
        for (const code of blocks) {
            expect(await diagnosticsOf(code), code).toEqual([]);
        }
    });

    test('type errors are tsc’s, at their place in the script', async () => {
        const found = await diagnosticsOf(`export async function arrange() {
    await cue('intro', { bars: '8' });
    await cue('intro');
}
`);
        expect(found.map(({ line }) => line)).toEqual([2, 3]);
    });

    test('a script sees nothing of the patch DSL, nor timers', async () => {
        const found = await diagnosticsOf(`export async function arrange() {
    $sine('c4');
    setTimeout(() => {}, 10);
    await cue('intro', { bars: 4 });
}
`);
        expect(found.map(({ line }) => line)).toEqual([2, 3]);
        expect(found[0].message).toContain('$sine');
    });

    test('flags a missing arrange, imports and a scope inside it', async () => {
        const found = await diagnosticsOf(`import { x } from './other';

export async function play() {
    scope('bass');
}
`);
        expect(found.map(({ message }) => message)).toEqual(
            expect.arrayContaining([
                expect.stringContaining('exports `async function arrange()`'),
                expect.stringContaining('imports nothing'),
                expect.stringContaining('top level'),
            ]),
        );
    });

    test('completes the song API and no DSL global', async () => {
        const found = labels(
            await ask(
                'completion',
                `export async function arrange() {\n    |\n}`,
            ),
        );
        expect(found).toEqual(
            expect.arrayContaining([
                'cue',
                'queue',
                'loopUntil',
                'bar',
                'scope',
                'midi',
            ]),
        );
        expect(found).not.toContain('$sine');
        expect(found).not.toContain('$slider');
    });

    test('hovers show the song API’s docs', async () => {
        const hover = await ask<Hover | null>(
            'hover',
            `export async function arrange() {\n    await c|ue('intro', { bars: 8 });\n}`,
        );
        expect(JSON.stringify(hover?.contents)).toContain('two bars before');
    });

    test('go to definition opens a song API name’s Docs page', async () => {
        const links = await ask<LocationLink[]>(
            'definition',
            `export async function arrange() {\n    await loopU|ntil(() => true, async () => {});\n}`,
        );
        expect(
            links.map(({ targetUri }) => parseDocsPageUri(targetUri)),
        ).toEqual([{ name: 'loopUntil', symbolType: 'song' }]);
    });

    test('go to definition of a midi function opens its Docs page', async () => {
        const links = await ask<LocationLink[]>(
            'definition',
            `midi.no|te(36).onPress(() => {});\nexport async function arrange() {}`,
        );
        expect(
            links.map(({ targetUri }) => parseDocsPageUri(targetUri)),
        ).toEqual([{ name: 'midi.note', symbolType: 'song' }]);
    });

    test('checks midi calls and their handlers against their types', async () => {
        const found = await diagnosticsOf(`midi.note('c2', { channel: '1' });
midi.cc(1).onChange((value: string) => queue(value, { on: 'nextBar' }));
midi.note(36)
    .onPress((velocity) => queue(velocity > 64 ? 'drop' : 'break', { on: 'nextBar' }))
    .onRelease(() => {});
export async function arrange() {
    await loopUntil(midi.note(36), async () => {
        await cue('verse', { bars: 8 });
    });
}
`);
        expect(found.map(({ line }) => line)).toEqual([1, 2]);
    });

    test('go to definition of the script’s own names stays in it', async () => {
        const uri = songUri();
        const { position, text } = atCursor(
            `const bars = 8;\nexport async function arrange() {\n    await cue('intro', { bars: ba|rs });\n}`,
        );
        client.open(uri, text);
        const links = await client.request<LocationLink[]>(
            'textDocument/definition',
            { position, textDocument: { uri } },
        );
        client.close(uri);
        expect(
            links.map(({ targetUri, targetSelectionRange }) => ({
                line: targetSelectionRange.start.line,
                targetUri,
            })),
        ).toEqual([{ line: 0, targetUri: uri }]);
    });

    test('follows edits of an open script', async () => {
        const uri = songUri();
        client.open(uri, SONG);
        client.change(uri, SONG.replace("'intro', { bars: 8 }", "'intro'"), 2);
        const found = await client.diagnostics(uri);
        client.close(uri);
        expect(found.map(({ range }) => range.start.line + 1)).toEqual([4]);
    });

    test('a patch beside a song keeps the DSL', async () => {
        const uri = `file:///ws/patch-${opened++}.sl`;
        client.open(uri, "tone: $sine('c4')");
        expect(await client.diagnostics(uri)).toEqual([]);
        client.close(uri);
    });
});
