import { describe, expect, test } from 'vitest';
import type { SongContext } from '../protocol';
import { shown } from './cursorText';
import { client, startClient } from './sharedClient';

startClient();

let opened = 0;

const SCRIPT = `export async function arrange() {
    await cue('intro', { bars: 4 });
    await cue('outro', { bars: 4 });
    await cue({ bass: 'drop', drums: 'gone' }, { bars: 4 });
    await cue('n7', { bars: 4 });
    await cue('intro', { bars: 4 });
}
`;

const context = (
    songUri: string,
    over: Partial<SongContext> = {},
): SongContext => ({
    nodes: ['n1', 'n7'].map((id) => ({
        id,
        labels: [],
        summary: [],
        ts: 0,
    })),
    problems: [],
    scenes: [
        { name: 'intro', nodeId: 'n1', summary: [], ts: 0 },
        { name: 'drop', nodeId: 'n1', summary: [], ts: 0 },
    ],
    slots: ['bass', 'drums'],
    songUri,
    ...over,
});

async function cueDiagnostics(text: string, over?: Partial<SongContext>) {
    const uri = `file:///ws/diagnosed-${opened++}.song.ts`;
    client.server.updateSongContext(context(uri, over));
    client.open(uri, text);
    const found = await client.diagnostics(uri);
    client.close(uri);
    return found
        .filter(({ source }) => source === 'shoreline')
        .map(({ message, range, severity }) => ({
            at: shown(text, range),
            message: typeof message === 'string' ? message : message.value,
            severity,
        }));
}

describe('song script cue diagnostics', () => {
    test('flag each name the history has neither as a scene nor as a node', async () => {
        expect(await cueDiagnostics(SCRIPT)).toEqual([
            {
                at: "2:14 'outro'",
                message:
                    'No scene or history node of this patch is named outro.',
                severity: 2,
            },
            {
                at: "3:37 'gone'",
                message:
                    'No scene or history node of this patch is named gone.',
                severity: 2,
            },
        ]);
    });

    test('put the background check’s problem on every cue of its ref', async () => {
        const found = await cueDiagnostics(SCRIPT, {
            problems: [
                { line: 2, message: 'bass: x is not defined', ref: 'intro' },
                {
                    line: 4,
                    message: 'never shown',
                    ref: 'bass: drop, drums: gone',
                },
            ],
        });
        expect(
            found
                .filter(({ message }) => message.startsWith('bass'))
                .map(({ at }) => at),
        ).toEqual(["1:14 'intro'", "5:14 'intro'"]);
        expect(found.map(({ message }) => message)).not.toContain(
            'never shown',
        );
    });

    test('put a computed cue’s problem on its line', async () => {
        const text = `export async function arrange() {
    const scene = 'intro';
    await cue(scene, { bars: 4 });
}
`;
        const found = await cueDiagnostics(text, {
            problems: [
                {
                    line: 3,
                    message: 'Name the slots this cue plays with scope(...)',
                    ref: '(computed)',
                },
            ],
        });
        expect(found.map(({ at }) => at)).toEqual(['2:14 scene']);
    });

    test('follow what Main tells next', async () => {
        const uri = `file:///ws/diagnosed-${opened++}.song.ts`;
        client.server.updateSongContext(context(uri));
        client.open(uri, SCRIPT);
        expect(await client.diagnostics(uri)).toHaveLength(2);
        client.server.updateSongContext(
            context(uri, {
                scenes: [
                    ...context(uri).scenes,
                    { name: 'outro', nodeId: 'n1', summary: [], ts: 0 },
                    { name: 'gone', nodeId: 'n1', summary: [], ts: 0 },
                ],
            }),
        );
        expect(await client.diagnostics(uri)).toEqual([]);
        client.close(uri);
    });

    test('a script Main told nothing about gets none', async () => {
        const uri = `file:///ws/untold-${opened++}.song.ts`;
        client.open(uri, SCRIPT);
        expect(await client.diagnostics(uri)).toEqual([]);
        client.close(uri);
    });
});
