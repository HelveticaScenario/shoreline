import { describe, expect, test } from 'vitest';
import { runPatch } from '../dsl/__tests__/runPatch';
import { reconcilePatchBySimilarity } from '../patchSimilarityRemap';

function graph({ modules, scopes = [] }: any): any {
    return {
        modules: modules.map((m: any) => ({ ...m })),
        scopes,
    };
}

describe('reconcilePatchBySimilarity', () => {
    test('no currentGraph => no remaps', () => {
        const desired = graph({
            modules: [
                { id: 'sine-1', moduleType: 'sine', params: { freq: 440 } },
            ],
        });

        const { moduleIdRemap, appliedPatch } = reconcilePatchBySimilarity(
            desired,
            null,
        );

        expect(moduleIdRemap).toEqual({});
        expect(appliedPatch).toBe(desired);
    });

    test('matches by params when ids differ', () => {
        const current = graph({
            modules: [
                {
                    id: 'a',
                    moduleType: 'sine',
                    params: { freq: 440, phase: 0 },
                },
            ],
        });

        const desired = graph({
            modules: [
                {
                    id: 'b',
                    moduleType: 'sine',
                    params: { freq: 440, phase: 0 },
                },
            ],
        });

        const { moduleIdRemap, appliedPatch } = reconcilePatchBySimilarity(
            desired,
            current,
            {
                ambiguityMargin: 0.05,
                matchThreshold: 0.9,
            },
        );

        expect(moduleIdRemap).toEqual({ a: 'b' });
        expect(appliedPatch).toBe(desired);
    });

    test('does not match across module types', () => {
        const current = graph({
            modules: [{ id: 'a', moduleType: 'sine', params: { freq: 440 } }],
        });

        const desired = graph({
            modules: [{ id: 'b', moduleType: 'noise', params: { freq: 440 } }],
        });

        const { moduleIdRemap } = reconcilePatchBySimilarity(desired, current, {
            matchThreshold: 0.1,
        });

        expect(moduleIdRemap).toEqual({});
    });

    test('ambiguity guard rejects ties', () => {
        const current = graph({
            modules: [
                { id: 'a', moduleType: 'sine', params: { freq: 440 } },
                { id: 'b', moduleType: 'sine', params: { freq: 440 } },
            ],
        });

        const desired = graph({
            modules: [{ id: 'x', moduleType: 'sine', params: { freq: 440 } }],
        });

        const { moduleIdRemap } = reconcilePatchBySimilarity(desired, current, {
            ambiguityMargin: 0.01,
            matchThreshold: 0.5,
        });

        // Both candidates tie, so we expect rejection.
        expect(moduleIdRemap).toEqual({});
    });

    test('returns multiple remaps when confident', () => {
        const current = graph({
            modules: [
                { id: 'a', moduleType: 'sine', params: { freq: 110 } },
                { id: 'b', moduleType: 'sine', params: { freq: 220 } },
            ],
        });

        const desired = graph({
            modules: [
                { id: 'x', moduleType: 'sine', params: { freq: 110 } },
                { id: 'y', moduleType: 'sine', params: { freq: 220 } },
            ],
        });

        const { moduleIdRemap } = reconcilePatchBySimilarity(desired, current, {
            ambiguityMargin: 0.05,
            matchThreshold: 0.9,
        });

        expect(moduleIdRemap).toEqual({ a: 'x', b: 'y' });
    });

    test('downstream usage disambiguates identical params', () => {
        const current = graph({
            modules: [
                { id: 'a', moduleType: 'sine', params: { freq: 440 } },
                { id: 'b', moduleType: 'sine', params: { freq: 440 } },
                {
                    id: 'filter-1',
                    moduleType: 'filter',
                    params: {
                        input: {
                            module: 'a',
                            port: 'output',
                            type: 'cable',
                        },
                    },
                },
            ],
        });

        const desired = graph({
            modules: [
                { id: 'x', moduleType: 'sine', params: { freq: 440 } },
                { id: 'y', moduleType: 'sine', params: { freq: 440 } },
                {
                    id: 'filter-1',
                    moduleType: 'filter',
                    params: {
                        input: {
                            module: 'x',
                            port: 'output',
                            type: 'cable',
                        },
                    },
                },
            ],
        });

        const { moduleIdRemap } = reconcilePatchBySimilarity(desired, current, {
            ambiguityMargin: 0.05,
            matchThreshold: 0.8,
        });

        expect(moduleIdRemap).toEqual({ a: 'x', b: 'y' });
    });

    test('remaps every module of a 300-module shuffled graph to its counterpart', () => {
        const N = 150;
        const perm = (i: number) => (i * 73) % N;

        const desiredModules: any[] = [];
        for (let i = 0; i < N; i++) {
            desiredModules.push({
                id: `s${i}`,
                moduleType: 'sine',
                params: { freq: (i + 1) * 1000, tag: `sine-${i}` },
            });
        }
        for (let i = 0; i < N; i++) {
            desiredModules.push({
                id: `g${i}`,
                moduleType: 'gain',
                params: {
                    gain: i,
                    input: {
                        module: `s${i}`,
                        port: 'output',
                        type: 'cable',
                    },
                    tag: `gain-${i}`,
                },
            });
        }

        const currentModules: any[] = [];
        for (let i = 0; i < N; i++) {
            const p = perm(i);
            currentModules.push({
                id: `a${i}`,
                moduleType: 'sine',
                params: { freq: (p + 1) * 1000, tag: `sine-${p}` },
            });
        }
        for (let i = 0; i < N; i++) {
            const p = perm(i);
            currentModules.push({
                id: `ga${i}`,
                moduleType: 'gain',
                params: {
                    gain: p,
                    input: {
                        module: `a${i}`,
                        port: 'output',
                        type: 'cable',
                    },
                    tag: `gain-${p}`,
                },
            });
        }

        const desired = graph({ modules: desiredModules });
        const current = graph({ modules: currentModules });

        const { moduleIdRemap } = reconcilePatchBySimilarity(desired, current, {
            ambiguityMargin: 0.1,
            matchThreshold: 0.95,
        });

        const expected: Record<string, string> = {};
        for (let i = 0; i < N; i++) {
            expected[`a${i}`] = `s${perm(i)}`;
            expected[`ga${i}`] = `g${perm(i)}`;
        }
        expect(moduleIdRemap).toEqual(expected);
    });

    describe('buffer_ref support', () => {
        test('matches modules connected via buffer_ref when ids differ', () => {
            const current = graph({
                modules: [
                    {
                        id: 'buf-1',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                    {
                        id: 'delay-1',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-1',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 24000,
                            },
                            time: 0.1,
                        },
                    },
                ],
            });
            const desired = graph({
                modules: [
                    {
                        id: 'buf-2',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                    {
                        id: 'delay-2',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-2',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 24000,
                            },
                            time: 0.1,
                        },
                    },
                ],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                desired,
                current,
                {
                    matchThreshold: 0.8,
                    ambiguityMargin: 0.05,
                },
            );

            expect(moduleIdRemap['buf-1']).toBe('buf-2');
            expect(moduleIdRemap['delay-1']).toBe('delay-2');
        });

        test('buffer_ref downstream usage disambiguates identical $buffer modules', () => {
            // Two $buffer modules with identical params, but different downstream consumers
            const current = graph({
                modules: [
                    {
                        id: 'buf-a',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                    {
                        id: 'buf-b',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                    {
                        id: 'delay-1',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-a',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 24000,
                            },
                            time: 0.1,
                        },
                    },
                ],
            });
            const desired = graph({
                modules: [
                    {
                        id: 'buf-x',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                    {
                        id: 'buf-y',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                    {
                        id: 'delay-2',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-x',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 24000,
                            },
                            time: 0.1,
                        },
                    },
                ],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                desired,
                current,
                {
                    matchThreshold: 0.8,
                    ambiguityMargin: 0.05,
                },
            );

            // buf-a should map to buf-x (both have downstream delayRead consumer)
            expect(moduleIdRemap['buf-a']).toBe('buf-x');
            // buf-b should map to buf-y (both have no downstream consumer)
            expect(moduleIdRemap['buf-b']).toBe('buf-y');
        });

        test('does not match buffer_ref modules across different types', () => {
            const current = graph({
                modules: [
                    {
                        id: 'buf-1',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.5 },
                    },
                ],
            });
            const desired = graph({
                modules: [
                    {
                        id: 'other-1',
                        moduleType: '$sine',
                        params: { freq: 440 },
                    },
                ],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                desired,
                current,
                {
                    matchThreshold: 0.1,
                },
            );

            expect(moduleIdRemap).toEqual({});
        });

        test('buffer_ref with different frameCount produces different features', () => {
            // Two $delayRead modules with different buffer specs should not be ambiguous
            const current = graph({
                modules: [
                    {
                        id: 'buf-short',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.1 },
                    },
                    {
                        id: 'buf-long',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 2.0 },
                    },
                    {
                        id: 'dr-1',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-short',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 4800,
                            },
                            time: 0.05,
                        },
                    },
                    {
                        id: 'dr-2',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-long',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 96000,
                            },
                            time: 1.0,
                        },
                    },
                ],
            });
            const desired = graph({
                modules: [
                    {
                        id: 'buf-s',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 0.1 },
                    },
                    {
                        id: 'buf-l',
                        moduleType: '$buffer',
                        params: { input: 0.0, length: 2.0 },
                    },
                    {
                        id: 'dr-a',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-s',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 4800,
                            },
                            time: 0.05,
                        },
                    },
                    {
                        id: 'dr-b',
                        moduleType: '$delayRead',
                        params: {
                            buffer: {
                                type: 'buffer_ref',
                                module: 'buf-l',
                                port: 'buffer',
                                lanes: 1,
                                frameCount: 96000,
                            },
                            time: 1.0,
                        },
                    },
                ],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                desired,
                current,
                {
                    matchThreshold: 0.8,
                    ambiguityMargin: 0.05,
                },
            );

            // Short buffer matched to short, long to long
            expect(moduleIdRemap['buf-short']).toBe('buf-s');
            expect(moduleIdRemap['buf-long']).toBe('buf-l');
            expect(moduleIdRemap['dr-1']).toBe('dr-a');
            expect(moduleIdRemap['dr-2']).toBe('dr-b');
        });
    });

    describe('bindings', () => {
        const chain = (binding: string, freq: number) => [
            {
                id: `${binding}/$saw-1`,
                moduleType: '$saw',
                params: { freq },
            },
            {
                id: `${binding}/$lpf-1`,
                moduleType: '$lpf',
                params: {
                    input: {
                        module: `${binding}/$saw-1`,
                        port: 'output',
                        type: 'cable',
                    },
                },
            },
        ];

        test('state never moves between bindings both patches have', () => {
            const current = graph({
                modules: [...chain('bass', 1), ...chain('lead', 2)],
            });
            const desired = graph({
                modules: [...chain('bass', 2), ...chain('lead', 1)],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                desired,
                current,
                { matchThreshold: 0.1 },
            );

            expect(moduleIdRemap).toEqual({});
        });

        test('a renamed binding keeps its modules', () => {
            const current = graph({
                modules: [...chain('bass', 1), ...chain('drums', 3)],
            });
            const desired = graph({
                modules: [...chain('lead', 1), ...chain('drums', 3)],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                desired,
                current,
                { ambiguityMargin: 0.05, matchThreshold: 0.5 },
            );

            expect(moduleIdRemap).toEqual({
                'bass/$lpf-1': 'lead/$lpf-1',
                'bass/$saw-1': 'lead/$saw-1',
            });
        });

        test.each([
            ['alike', chain('x', 1), chain('y', 1), 1],
            ['nearly alike', chain('x', 1), chain('y', 1.05), 1.05],
            ['swapped', chain('y', 1.05), chain('x', 1), 1.05],
        ])(
            'two bindings renamed at once keep their modules: %s',
            (_, first, second, freq) => {
                const { moduleIdRemap } = reconcilePatchBySimilarity(
                    graph({ modules: [...first, ...second] }),
                    graph({ modules: [...chain('a', 1), ...chain('b', freq)] }),
                );

                expect(moduleIdRemap).toEqual({
                    'a/$lpf-1': 'x/$lpf-1',
                    'a/$saw-1': 'x/$saw-1',
                    'b/$lpf-1': 'y/$lpf-1',
                    'b/$saw-1': 'y/$saw-1',
                });
            },
        );

        test.each([
            [
                'gone',
                [...chain('bass', 1), ...chain('lead', 1.05)],
                chain('lead', 1),
            ],
            [
                'new',
                chain('bass', 1),
                [...chain('bass', 1.05), ...chain('pad', 1)],
            ],
        ])(
            'a binding that stays keeps its modules when one more like it is %s',
            (_, current, desired) => {
                const { moduleIdRemap } = reconcilePatchBySimilarity(
                    graph({ modules: desired }),
                    graph({ modules: current }),
                );

                expect(moduleIdRemap).toEqual({});
            },
        );

        test('a renamed binding is the one alike as a whole', () => {
            const longer = [
                ...chain('b', 1),
                { id: 'b/$hpf-1', moduleType: '$hpf', params: {} },
            ];

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                graph({ modules: chain('x', 1) }),
                graph({ modules: [...longer, ...chain('a', 1)] }),
            );

            expect(moduleIdRemap).toEqual({
                'a/$lpf-1': 'x/$lpf-1',
                'a/$saw-1': 'x/$saw-1',
            });
        });

        test('a new binding unlike the one that is gone takes no state', () => {
            const added = graph({
                modules: [
                    {
                        id: 'pad/$saw-1',
                        moduleType: '$saw',
                        params: { freq: 9 },
                    },
                    { id: 'pad/$hpf-1', moduleType: '$hpf', params: {} },
                ],
            });

            const { moduleIdRemap } = reconcilePatchBySimilarity(
                added,
                graph({ modules: chain('bass', 1) }),
            );

            expect(moduleIdRemap).toEqual({});
        });
    });
});

describe('the state of the modules of an updated patch', () => {
    const remapOf = (before: string, after: string) =>
        reconcilePatchBySimilarity(
            runPatch(after).patch,
            runPatch(before).patch,
        ).moduleIdRemap;

    test('follows a renamed track, and never moves between two that stay', () => {
        const before = 'bass: $saw("c2")\nlead: $saw("e2")';
        const swapped = remapOf(before, 'bass: $saw("e2")\nlead: $saw("c2")');
        expect(swapped['bass/$saw-1']).toBeUndefined();
        expect(swapped['lead/$saw-1']).toBeUndefined();
        const renamed = remapOf(before, 'bass: $saw("c2")\npad: $saw("e2")');
        expect(renamed['lead/$saw-1']).toBe('pad/$saw-1');
    });

    const VOICE = '.plate().wet(2)';
    const GATED = ".amp($adsr($cycle($('1 0 1 0'))))" + VOICE;

    test.each(['a', 'x'])(
        'follows a module past one of its type written before it, in a track %s',
        (name) => {
            const one = (track: string) =>
                `${track}: $saw('c2').lpf(300)${VOICE}`;
            const two = (track: string) =>
                `${track}: $saw('c2').lpf(5).lpf(300)${VOICE}`;
            expect(remapOf(one('a'), two(name))).toMatchObject({
                'a/$lpf-1': `${name}/$lpf-2`,
            });
            expect(remapOf(two('a'), one(name))).toMatchObject({
                'a/$lpf-2': `${name}/$lpf-1`,
            });
        },
    );

    test.each(['a', 'x'])(
        'stays with the gate of a track %s that gets a pitch pattern',
        (name) => {
            expect(
                remapOf(
                    `a: $saw('c2')${GATED}`,
                    `${name}: $saw($cycle($('c2 g2 e2')))${GATED}`,
                ),
            ).toMatchObject({ 'a/$cycle-1': `${name}/$cycle-2` });
        },
    );

    test.each(['', "\nb: $saw('g4').hpf(900)"])(
        'follows a one-module track renamed and retuned',
        (others) => {
            expect(
                remapOf(`a: $sine('c2')${others}`, `x: $sine('d2')${others}`),
            ).toMatchObject({ 'a/$sine-1': 'x/$sine-1' });
        },
    );

    test('goes by count for modules of a renamed track that are all alike', () => {
        const alike = (name: string) =>
            `${name}: $mix([$noise('white'), $noise('white')]).lpf(300)${VOICE}`;
        expect(remapOf(alike('a'), alike('x'))).toMatchObject({
            'a/$noise-1': 'x/$noise-1',
            'a/$noise-2': 'x/$noise-2',
        });
    });

    test('follows a module moved between a track and a new const', () => {
        const inline = 'pad: $lpf($saw("c2"), "500hz")';
        const extracted = 'const s = $saw("c2")\npad: $lpf(s, "500hz")';
        expect(remapOf(inline, extracted)).toEqual({
            'pad/$saw-1': 's/$saw-1',
        });
        expect(remapOf(extracted, inline)).toEqual({
            's/$saw-1': 'pad/$saw-1',
        });
        expect(
            remapOf(
                `${inline}\nlead: $hpf($sine("c4"), "500hz")`,
                `${extracted}\nlead: $hpf(s, "500hz")`,
            ),
        ).toMatchObject({ 'pad/$saw-1': 's/$saw-1' });
    });
});

describe('the tracks of a patch that runs', () => {
    const track = (name: string, notes: string, cutoff: number) =>
        `${name}: $saw($cycle($('${notes}'))).lpf(${cutoff}).plate().wet(2)`;
    const low = (name: string) => track(name, 'c2', 300);
    const high = (name: string) => track(name, 'c4', 900);

    test.each([
        ['both renamed', ['low', 'high']],
        ['both renamed and put in the other order', ['high', 'low']],
        ['the first deleted and the second renamed', ['high']],
        ['the second deleted and the first renamed', ['low']],
        ['a new one above both renamed', ['new', 'low', 'high']],
    ])('go by how they sound, not by their place: %s', (_, order) => {
        const texts: Record<string, string> = {
            high: high('y'),
            low: low('x'),
            new: track('z', 'g3 a3 b3', 4000),
        };
        const { modules } = runPatch([low('a'), high('b')].join('\n')).patch;
        const { moduleIdRemap } = reconcilePatchBySimilarity(
            runPatch(order.map((name) => texts[name]).join('\n')).patch,
            graph({ modules }),
        );
        for (const [name, was, now] of [
            ['low', 'a', 'x'],
            ['high', 'b', 'y'],
        ]) {
            const own = modules
                .map(({ id }) => id)
                .filter((id) => id.startsWith(`${was}/`));
            expect(own.length).toBeGreaterThan(3);
            expect(own.map((id) => moduleIdRemap[id])).toEqual(
                own.map((id) =>
                    order.includes(name) ? id.replace(was, now) : undefined,
                ),
            );
        }
    });
});
