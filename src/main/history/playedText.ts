import {
    applyEdits,
    buildPatchDocumentTree,
    parseShoreline,
    type PatchSlotNode,
    type SourceEdit,
} from '@shoreline/lang';
import type { PlayedSubmission } from '../committedSlots';

type Played = Pick<PlayedSubmission, 'snapshots' | 'source'>;

const slotsOf = (text: string): PatchSlotNode[] =>
    buildPatchDocumentTree(
        parseShoreline(text, { cache: false, recover: true }),
    ).slots.filter((slot) => slot.kind !== 'type');

/** Whether `slots` play exactly what `snapshots` do. */
const playsAs = (
    slots: readonly PatchSlotNode[],
    snapshots: Played['snapshots'],
): boolean =>
    slots.length === snapshots.size &&
    slots.every(
        (slot) => snapshots.get(slot.id)?.sourceText === slot.sourceText,
    );

/** `end` in `text`, moved past the line break when only that follows it. */
function endWithBreak(text: string, end: number): number {
    const rest = /^[ \t]*;?[ \t]*\r?\n/.exec(text.slice(end));
    return rest ? end + rest[0].length : end;
}

/**
 * The text a history keeps for what plays: the buffer text of the run it
 * takes from, with each slot as it plays, so the node keeps the buffer's
 * layout and comments. A session run plays only its sender's edits, and its
 * source is its slots joined, without anything written between them. The
 * played source is kept when the buffer text cannot be made to play the same.
 */
export function playedText(
    { snapshots, source }: Played,
    bufferText: string | undefined,
): string {
    if (bufferText === undefined || bufferText === source) {
        return source;
    }
    const slots = slotsOf(bufferText);
    if (playsAs(slots, snapshots)) {
        return bufferText;
    }
    const slotEdits: SourceEdit[] = [];
    const endById = new Map<string, number>();
    for (const { id, sourceText, span } of slots) {
        const played = snapshots.get(id);
        if (!played) {
            const end = endWithBreak(bufferText, span.end);
            slotEdits.push({ end, start: span.start, text: '' });
            continue;
        }
        endById.set(id, span.end);
        if (played.sourceText !== sourceText) {
            slotEdits.push({ ...span, text: played.sourceText });
        }
    }
    /** Slots the buffer lacks, by the offset they go in at. */
    const missing = new Map<number, string[]>();
    let after: number | undefined;
    const inOrder = [...snapshots.values()].sort((a, b) => a.order - b.order);
    for (const { id, sourceText } of inOrder) {
        const end = endById.get(id);
        if (end !== undefined) {
            after = end;
            continue;
        }
        const at = after ?? 0;
        missing.set(at, [...(missing.get(at) ?? []), sourceText]);
    }
    const insertions = [...missing].map(([at, texts]) => ({
        end: at,
        start: at,
        text: at === 0 ? `${texts.join('\n')}\n` : `\n${texts.join('\n')}`,
    }));
    // Of edits that start together, an insertion goes first.
    const { text } = applyEdits(bufferText, [...insertions, ...slotEdits]);
    return playsAs(slotsOf(text), snapshots) ? text : source;
}
