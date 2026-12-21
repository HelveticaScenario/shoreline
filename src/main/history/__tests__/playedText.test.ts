import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { CommittedSlot } from '../../dsl/slotRegistry';
import { assembleSnapshots } from '../../__tests__/playedRunsFixture';
import { playedText } from '../playedText';

const BUFFER = [
    '// the groove',
    "bass: $saw('c2')",
    '',
    "lead: $sine('c4')",
    '',
].join('\n');

/** The committed slots of `text`, as the slot registry holds them. */
function committed(text: string): Map<string, CommittedSlot> {
    const { slots } = buildPatchDocumentTree(
        parseShoreline(text, { cache: false, recover: true }),
    );
    return new Map(
        slots.map((slot, order) => [
            slot.id,
            {
                hardDeps: [],
                id: slot.id,
                kind: slot.kind,
                name: slot.name,
                order,
                sourceText: slot.sourceText,
            },
        ]),
    );
}

const textsOf = (snapshots: ReadonlyMap<string, CommittedSlot>) =>
    Object.fromEntries(
        [...snapshots].map(([id, { sourceText }]) => [id, sourceText]),
    );

describe('playedText', () => {
    it('keeps the buffer text when every slot plays as written', () => {
        const snapshots = committed(BUFFER);
        const source = assembleSnapshots(snapshots);
        expect(source).not.toBe(BUFFER);
        expect(playedText({ snapshots, source }, BUFFER)).toBe(BUFFER);
    });

    it("puts what plays in the buffer's layout when a slot holds an unplayed edit", () => {
        const playing = BUFFER.replace("'c4'", "'e4'");
        const snapshots = committed(playing);
        const source = assembleSnapshots(snapshots);
        expect(playedText({ snapshots, source }, BUFFER)).toBe(playing);
    });

    it('leaves out a slot that does not play yet', () => {
        const snapshots = committed(BUFFER);
        const source = assembleSnapshots(snapshots);
        const buffer = BUFFER.replace('lead:', "pad: $tri('g3')\nlead:");
        expect(playedText({ snapshots, source }, buffer)).toBe(BUFFER);
    });

    it.each([
        ['last', `${BUFFER}pad: $tri('g3')\n`],
        ['first', `pad: $tri('g3')\n${BUFFER}`],
    ])(
        'puts back a slot the buffer lacks that still plays %s',
        (_place, playing) => {
            const snapshots = committed(playing);
            const source = assembleSnapshots(snapshots);
            const text = playedText({ snapshots, source }, BUFFER);
            expect(text).toContain('// the groove');
            expect(text).not.toContain(';');
            expect(textsOf(committed(text))).toEqual(textsOf(snapshots));
        },
    );

    it('keeps the played source when the buffer cannot be made to play it', () => {
        const snapshots = committed(BUFFER);
        const source = assembleSnapshots(snapshots);
        expect(
            playedText({ snapshots, source }, `lead: $sine(\n${BUFFER}`),
        ).toBe(source);
    });

    it('always holds the same slots as what plays', () => {
        const lineArb = fc.constantFrom<fc.Arbitrary<string>[]>([
            fc.constantFrom('', "const cut = $slider('cut', 1, 0, 5)"),
            fc.constantFrom('', "bass: $saw('c2')", "bass: $saw('c3') // low"),
            fc.constantFrom('', "lead: $sine('c4')", "lead: $sine('g4');"),
            fc.constantFrom('', 'arp: $tri(\n  "e4",\n)'),
            fc.constantFrom('', '$setTempo(98)', '$setTempo(120)'),
            fc.constantFrom('', '// between', '/* a\nb */'),
        ]);
        const textArb = lineArb
            .chain((lines) => fc.tuple(...lines))
            .chain((lines) =>
                fc.shuffledSubarray(lines, { minLength: lines.length }),
            )
            .map((lines) => `${lines.join('\n')}\n`);
        void fc.assert(
            fc.property(textArb, textArb, (playing, buffer) => {
                const snapshots = committed(playing);
                const source = assembleSnapshots(snapshots);
                const text = playedText({ snapshots, source }, buffer);
                expect(textsOf(committed(text))).toEqual(textsOf(snapshots));
            }),
            { numRuns: 200, seed: 597 },
        );
    });

    it('keeps the played source without a buffer text', () => {
        const snapshots = committed(BUFFER);
        const source = assembleSnapshots(snapshots);
        expect(playedText({ snapshots, source }, undefined)).toBe(source);
    });
});
