import { buildPatchDocumentTree, parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { assembleSnapshots, type CommittedSlot } from '../../dsl/slotRegistry';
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
                symbolicDeps: [],
            },
        ]),
    );
}

describe('playedText', () => {
    it('keeps the buffer text when every slot plays as written', () => {
        const snapshots = committed(BUFFER);
        const source = assembleSnapshots(snapshots);
        expect(source).not.toBe(BUFFER);
        expect(playedText({ snapshots, source }, BUFFER)).toBe(BUFFER);
    });

    it('keeps the played source when a slot plays other text', () => {
        const snapshots = committed(BUFFER.replace("'c4'", "'e4'"));
        const source = assembleSnapshots(snapshots);
        expect(playedText({ snapshots, source }, BUFFER)).toBe(source);
    });

    it('keeps the played source when a slot the buffer lacks still plays', () => {
        const snapshots = committed(`${BUFFER}pad: $tri('g3')\n`);
        const source = assembleSnapshots(snapshots);
        expect(playedText({ snapshots, source }, BUFFER)).toBe(source);
    });

    it('keeps the played source without a buffer text', () => {
        const snapshots = committed(BUFFER);
        const source = assembleSnapshots(snapshots);
        expect(playedText({ snapshots, source }, undefined)).toBe(source);
    });
});
