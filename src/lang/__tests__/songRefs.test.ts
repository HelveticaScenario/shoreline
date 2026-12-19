import { describe, expect, test } from 'vitest';
import { readSongScript } from '../song/songRefs';

const SCRIPT = `scope('drums', 'bass');

export async function arrange() {
    await cue('intro', { bars: 8 });
    await cue(\`groove\`, { bars: 8 });
    await loopUntil(() => bar() > 32, async () => {
        await cue({ bass: 'drop-a', 'drums': 'intro' }, { bars: 8 });
    });
    const name = pick();
    await cue(name, { bars: 4 });
    queue('outro', { on: 'nextBar' });
}
`;

describe('readSongScript', () => {
    test('reads literal and dynamic refs with their lines and spans', () => {
        const script = readSongScript(SCRIPT);
        expect(script.refs.map(({ line, target }) => [line, target])).toEqual([
            [4, { kind: 'node', name: 'intro' }],
            [5, { kind: 'node', name: 'groove' }],
            [
                7,
                {
                    entries: [
                        {
                            name: 'drop-a',
                            slot: 'bass',
                            span: expect.any(Object),
                            valueSpan: expect.any(Object),
                        },
                        {
                            name: 'intro',
                            slot: 'drums',
                            span: expect.any(Object),
                            valueSpan: expect.any(Object),
                        },
                    ],
                    kind: 'map',
                },
            ],
            [10, { kind: 'dynamic' }],
            [11, { kind: 'node', name: 'outro' }],
        ]);
        const [intro] = script.refs;
        expect(SCRIPT.slice(intro.span.start, intro.span.end)).toBe("'intro'");
        const map = script.refs[2].target;
        const drop = map.kind === 'map' ? map.entries[0].valueSpan : null;
        expect(drop && SCRIPT.slice(drop.start, drop.end)).toBe("'drop-a'");
    });

    test('reads scope calls, the arrange export and no imports', () => {
        const script = readSongScript(SCRIPT);
        expect(script.scopes).toEqual([
            {
                line: 1,
                slots: ['drums', 'bass'],
                span: { end: 22, start: 0 },
                topLevel: true,
            },
        ]);
        expect(script.arrange).toBe(true);
        expect(script.imports).toEqual([]);
        expect(script.syntaxError).toBeNull();
    });

    test('tells a scope call inside a function and with a dynamic argument', () => {
        const script = readSongScript(
            'export const arrange = async () => { scope(slot, "pad") }',
        );
        expect(script.arrange).toBe(true);
        expect(script.scopes).toMatchObject([
            { slots: ['pad'], topLevel: false },
        ]);
    });

    test('finds imports and requires, and a missing arrange', () => {
        const script = readSongScript(
            "import fs from 'node:fs';\nconst cp = require('child_process');\nexport function play() {}\n",
        );
        expect(script.imports.map(({ line }) => line)).toEqual([1, 2]);
        expect(script.arrange).toBe(false);
    });

    test('reads an exported specifier and a map with a computed key', () => {
        const script = readSongScript(
            "async function arrange() { await cue({ [k]: 'a', pad: x }, { bars: 1 }) }\nexport { arrange };",
        );
        expect(script.arrange).toBe(true);
        expect(script.refs[0].target).toMatchObject({
            entries: [
                { name: 'a', slot: null },
                { name: null, slot: 'pad' },
            ],
            kind: 'map',
        });
    });

    test('reports a syntax error with its line', () => {
        const script = readSongScript(
            'export async function arrange() {\n  await cue(\n',
        );
        expect(script.syntaxError?.line).toBe(3);
        expect(script.refs).toEqual([]);
    });

    test('reads TypeScript', () => {
        const script = readSongScript(
            "type Ref = string;\nconst r: Ref = 'x';\nexport async function arrange(): Promise<void> { await cue(r as Ref, { bars: 2 }); }",
        );
        expect(script.syntaxError).toBeNull();
        expect(script.refs[0].target).toEqual({ kind: 'dynamic' });
    });
});
