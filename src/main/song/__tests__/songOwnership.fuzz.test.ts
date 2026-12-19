import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { slotTextsOf, withSlotFrom } from '../composeCue';
import { inferredScope, SongOwnership } from '../songOwnership';
import { SongReturn, runOfSource } from '../songReturn';
import { fuzzOptions } from './fuzzRuns';
import { TRACKS, slotText } from './songTexts';

const START = TRACKS.map((name) => slotText(name, 1)).join('\n\n') + '\n';

type Op =
    | { kind: 'cue'; slot: string; variant: number }
    | { kind: 'edit'; slot: string; variant: number }
    | { kind: 'run' }
    | { kind: 'reattach'; slot: string };

const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.record({
        kind: fc.constant('cue' as const),
        slot: fc.constantFrom(...TRACKS),
        variant: fc.integer({ max: 9, min: 4 }),
    }),
    fc.record({
        kind: fc.constant('edit' as const),
        slot: fc.constantFrom(...TRACKS),
        variant: fc.integer({ max: 9, min: 1 }),
    }),
    fc.record({ kind: fc.constant('run' as const) }),
    fc.record({
        kind: fc.constant('reattach' as const),
        slot: fc.constantFrom(...TRACKS),
    }),
);

const setText = (text: string, slot: string, variant: number) =>
    withSlotFrom(text, slotText(slot, variant), slot);

describe('song ownership', () => {
    test('a slot detaches exactly when a run of an edit of it lands, and runs leave attached slots to the song', async () => {
        await fc.assert(
            fc.property(
                fc.subarray(TRACKS, { minLength: 1 }),
                fc.array(opArb, { maxLength: 30 }),
                (owned, ops) => {
                    const returns = new SongReturn(runOfSource(START));
                    const ownership = new SongOwnership((name) =>
                        returns.textOf(name),
                    );
                    ownership.own(owned);
                    let buffer = START;
                    /** What the engine was last sent. */
                    let latest = START;
                    /** The model: each owned slot's reference, and whether it is detached. */
                    const reference = new Map(
                        owned.map((n) => [n, slotTextsOf(START).get(n)]),
                    );
                    const detached = new Set<string>();
                    for (const op of ops) {
                        switch (op.kind) {
                            case 'cue':
                                if (
                                    owned.includes(op.slot) &&
                                    !detached.has(op.slot)
                                ) {
                                    latest = setText(
                                        latest,
                                        op.slot,
                                        op.variant,
                                    );
                                }
                                break;
                            case 'edit':
                                buffer = setText(buffer, op.slot, op.variant);
                                break;
                            case 'run': {
                                const { detaching, source } = ownership.overlay(
                                    buffer,
                                    latest,
                                );
                                const bufferTexts = slotTextsOf(buffer);
                                const expected = owned.filter(
                                    (n) =>
                                        !detached.has(n) &&
                                        bufferTexts.get(n) !== reference.get(n),
                                );
                                expect(detaching.sort()).toEqual(
                                    expected.sort(),
                                );
                                ownership.detach(detaching);
                                expected.forEach((n) => detached.add(n));
                                const played = slotTextsOf(source);
                                const latestTexts = slotTextsOf(latest);
                                for (const name of TRACKS) {
                                    expect(played.get(name)).toBe(
                                        owned.includes(name) &&
                                            !detached.has(name)
                                            ? latestTexts.get(name)
                                            : bufferTexts.get(name),
                                    );
                                }
                                latest = source;
                                break;
                            }
                            case 'reattach': {
                                const was = detached.has(op.slot);
                                expect(ownership.reattach(op.slot)).toBe(was);
                                if (was) {
                                    returns.adopt(op.slot, latest);
                                    detached.delete(op.slot);
                                    reference.set(
                                        op.slot,
                                        slotTextsOf(latest).get(op.slot),
                                    );
                                }
                                break;
                            }
                        }
                        expect(ownership.detached.sort()).toEqual(
                            [...detached].sort(),
                        );
                    }
                },
            ),
            fuzzOptions(150),
        );
    });

    test('without scope, the song owns the slots its cues change from the buffer', () => {
        const base = "bass: $saw('c2')\npad: $sine('c4')\nlead: $saw('c3')\n";
        expect(
            inferredScope(base, [
                { kind: 'whole', text: "bass: $saw('c1')\npad: $sine('c4')\n" },
                {
                    kind: 'map',
                    slots: [
                        ['pad', "pad: $sine('c4')\n"],
                        ['arp', "arp: $saw('c5')\n"],
                    ],
                },
            ]).sort(),
        ).toEqual(['arp', 'bass', 'lead']);
    });

    test('Stop returns each slot to its text when the song took it', () => {
        const returns = new SongReturn(runOfSource(START));
        const played = setText(setText(START, 'bass', 7), 'pad', 8);
        expect(slotTextsOf(returns.over(played, ['bass']))).toEqual(
            slotTextsOf(setText(START, 'pad', 8)),
        );
    });
});
