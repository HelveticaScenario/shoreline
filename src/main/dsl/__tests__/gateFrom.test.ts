/**
 * A gate input marked `gateFrom` that a patch leaves unset takes the `_gate`
 * of the module playing its source input, lane for lane, when every lane of
 * that input has one.
 */

import { describe, expect, test } from 'vitest';
import { runPatch } from './runPatch';

type Cable = { module: string; port: string; lane: number };

function moduleGate(
    source: string,
    moduleType: string,
): { gate: unknown; ids: Map<string, string> } {
    const { patch } = runPatch(source);
    const module = patch.modules.find((m) => m.moduleType === moduleType)!;
    const ids = new Map(patch.modules.map((m) => [m.id, m.moduleType]));
    return { gate: module.params.gate, ids };
}

function arpGate(source: string): { gate: unknown; ids: Map<string, string> } {
    return moduleGate(source, '$arp');
}

function expectMidiGates(gate: unknown, ids: Map<string, string>): void {
    const cables = gate as Cable[];
    expect(cables).toHaveLength(3);
    for (const [i, cable] of cables.entries()) {
        expect(ids.get(cable.module)).toBe('$midiCV');
        expect(cable.port).toBe('gate');
        expect(cable.lane).toBe(i);
    }
}

describe('gateFrom', () => {
    test("an unset gate takes the source module's _gate, lane for lane", () => {
        const { gate, ids } = arpGate(
            'const midi = $midiCV({ lanes: 3 })\nkeys: $saw($arp(midi, 0))',
        );
        const cables = gate as Cable[];
        expect(cables).toHaveLength(3);
        for (const [i, cable] of cables.entries()) {
            expect(ids.get(cable.module)).toBe('$midiCV');
            expect(cable.port).toBe('gate');
            expect(cable.lane).toBe(i);
        }
    });

    test('a pattern played as the notes gates them by its own _gate', () => {
        const { gate, ids } = arpGate('keys: $saw($arp($`[c3,e3,g3]`, 0))');
        const cables = gate as Cable[];
        expect(cables.length).toBeGreaterThan(0);
        expect(cables.every((c) => c.port === 'gate')).toBe(true);
        expect(new Set(cables.map((c) => ids.get(c.module))).size).toBe(1);
    });

    test('an explicit gate wins', () => {
        const { gate } = arpGate(
            'const midi = $midiCV({ lanes: 3 })\nkeys: $saw($arp(midi, 0, { gate: 5 }))',
        );
        expect(JSON.stringify(gate)).not.toContain('"gate"');
    });

    test('undefined leaves the gate unpatched', () => {
        const { gate } = arpGate(
            'const midi = $midiCV({ lanes: 3 })\nkeys: $saw($arp(midi, 0, { gate: undefined }))',
        );
        expect(gate).toBeUndefined();
    });

    test('a lane without a gated source leaves the gate unpatched', () => {
        for (const notes of ["'c3:M7'", "[midi, 'c3']", 'midi.add(1)']) {
            const { gate } = arpGate(
                `const midi = $midiCV({ lanes: 3 })\nkeys: $saw($arp(${notes}, 0))`,
            );
            expect(gate, notes).toBeUndefined();
        }
    });

    describe("$arp's indexGate", () => {
        function gates(source: string) {
            const { patch } = runPatch(source);
            const arp = patch.modules.find((m) => m.moduleType === '$arp')!;
            const ids = new Map(patch.modules.map((m) => [m.id, m.moduleType]));
            const read = (gate: unknown) =>
                (gate as Cable[] | undefined)?.map((c) => [
                    ids.get(c.module),
                    c.port,
                    c.lane,
                ]);
            return {
                gate: read(arp.params.gate),
                indexGate: read(arp.params.indexGate),
            };
        }

        test("follows a pattern index's _gate beside the notes' own", () => {
            expect(
                gates(
                    'const midi = $midiCV({ lanes: 2 })\nkeys: $saw($arp(midi, $`0 ~ 2`))',
                ),
            ).toEqual({
                gate: [
                    ['$midiCV', 'gate', 0],
                    ['$midiCV', 'gate', 1],
                ],
                indexGate: [['$cycle', 'gate', 0]],
            });
        });

        test('follows a $midiCV index, lane for lane', () => {
            expect(
                gates(
                    "const midi = $midiCV({ lanes: 2 })\nkeys: $saw($arp('c3:M7', midi))",
                ),
            ).toEqual({
                gate: undefined,
                indexGate: [
                    ['$midiCV', 'gate', 0],
                    ['$midiCV', 'gate', 1],
                ],
            });
        });

        test('stays unpatched for an index without a _gate', () => {
            for (const index of [
                '0',
                "$saw('1hz').range(0, 8)",
                '$step([0, 2], $clock._beatTrigger)',
                '[$`0 1`, 2]',
            ]) {
                expect(
                    gates(`keys: $saw($arp('c3:M7', ${index}))`).indexGate,
                    index,
                ).toBeUndefined();
            }
        });

        test('undefined leaves it unpatched, and the notes gated', () => {
            const { gate, indexGate } = gates(
                'const midi = $midiCV({ lanes: 2 })\nkeys: $saw($arp(midi, $`0 1`, { indexGate: undefined }))',
            );
            expect(gate).toHaveLength(2);
            expect(indexGate).toBeUndefined();
        });
    });

    test("$inversion follows its input's _gate", () => {
        const { gate, ids } = moduleGate(
            'const midi = $midiCV({ lanes: 3 })\nchord: $saw($inversion(midi, 1))',
            '$inversion',
        );
        expectMidiGates(gate, ids);
    });

    test("$quantizer follows its scale's _gate", () => {
        const { gate, ids } = moduleGate(
            'const midi = $midiCV({ lanes: 3 })\nkeys: $sine($quantizer($sine(1), midi))',
            '$quantizer',
        );
        expectMidiGates(gate, ids);
    });

    test("a pattern scale follows its $cycle's _gate", () => {
        const { gate, ids } = moduleGate(
            'keys: $sine($quantizer($sine(1), $`c e g`))',
            '$quantizer',
        );
        const cables = gate as Cable[];
        expect(cables.map((c) => [ids.get(c.module), c.port])).toEqual([
            ['$cycle', 'gate'],
        ]);
    });

    test('a scale literal leaves $quantizer ungated', () => {
        const { gate } = moduleGate(
            "keys: $sine($quantizer($sine(1), 'c(major)'))",
            '$quantizer',
        );
        expect(gate).toBeUndefined();
    });
});
