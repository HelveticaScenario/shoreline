import type { PatchSlotNode } from '@shoreline/lang';
import type { editor } from 'monaco-editor';
import { slotChanges } from '../../shared/historySlots';
import { applyAsOneUndoStep } from './applyAsOneUndoStep';

/** Text put over the buffer's `[start, end)`. */
export interface PullTextEdit {
    start: number;
    end: number;
    text: string;
}

/** A Pull the buffer can't take: the 1-based line of its first slot that doesn't parse. */
export interface PullRefusal {
    refused: number;
}

const SEPARATOR = '\n\n';

const lineAt = (text: string, offset: number): number =>
    text.slice(0, offset).split('\n').length;

const unparsed = (slot: PatchSlotNode): boolean =>
    slot.kind === 'broken' || slot.validity === 'syntax_error';

/**
 * Whether `slot`'s id names the same slot in any text: a declared name or a
 * global setting, never a position (`broken:0`), a repeat (`call:$x#1`) or
 * the shape of an unnamed statement, which unrelated slots can share.
 */
const isStable = (slot: PatchSlotNode): boolean =>
    !slot.id.startsWith('broken:') &&
    !/#\d+$/.test(slot.id) &&
    (slot.name !== null || slot.kind === 'globalSetting');

/**
 * Where a slot goes after `slot`: the end of its last line, unless the next
 * slot starts on that line too.
 */
function endOfSlotLine(
    liveText: string,
    slot: PatchSlotNode,
    next: PatchSlotNode | undefined,
): number {
    const newline = liveText.indexOf('\n', slot.span.end);
    const lineEnd = newline === -1 ? liveText.length : newline;
    return next && next.fullSpan.start < lineEnd ? slot.span.end : lineEnd;
}

/**
 * The one edit that makes slot `slotId` of the buffer hold the node's text:
 * the buffer's slot of the same name replaced, or the node's slot inserted
 * after the nearest earlier named slot of the node that the buffer has, else
 * before the nearest later one, else at the end, a blank line apart. Null when the node has no such
 * slot or the buffer's already matches; inserting into a buffer with a slot
 * that doesn't parse is refused, as its slots can't be placed.
 */
export function pullEdit(
    liveText: string,
    nodeText: string,
    slotId: string,
): PullTextEdit | PullRefusal | null {
    const { after: nodeById, before: live } = slotChanges(liveText, nodeText);
    const pulled = nodeById.get(slotId);
    if (!pulled) {
        return null;
    }
    // Only a slot both texts name alike is the same slot: any other is
    // inserted, never put over an unrelated statement that shares its id.
    const liveIndex = new Map(
        live.flatMap((slot, index) =>
            isStable(slot) ? [[slot.id, index] as const] : [],
        ),
    );
    const current = isStable(pulled)
        ? live[liveIndex.get(slotId) ?? -1]
        : undefined;
    if (current) {
        if (current.sourceText === pulled.sourceText) {
            return null;
        }
        // A slot that doesn't parse can span the whitespace around it, which
        // separates it from its neighbours.
        const { sourceText, span } = current;
        return {
            end: span.start + sourceText.trimEnd().length,
            start:
                span.start + sourceText.length - sourceText.trimStart().length,
            text: pulled.sourceText,
        };
    }
    const broken = live.find(unparsed);
    if (broken) {
        return { refused: lineAt(liveText, broken.span.start) };
    }
    const order = [...nodeById.keys()];
    const at = order.indexOf(slotId);
    const earlier = order.slice(0, at).findLast((id) => liveIndex.has(id));
    if (earlier !== undefined) {
        const index = liveIndex.get(earlier)!;
        const offset = endOfSlotLine(liveText, live[index], live[index + 1]);
        return {
            end: offset,
            start: offset,
            text: SEPARATOR + pulled.sourceText,
        };
    }
    const later = order.slice(at + 1).find((id) => liveIndex.has(id));
    if (later !== undefined) {
        const offset = live[liveIndex.get(later)!].fullSpan.start;
        return {
            end: offset,
            start: offset,
            text: pulled.sourceText + SEPARATOR,
        };
    }
    const end = liveText.length;
    const lead =
        liveText.trim() === ''
            ? ''
            : liveText.endsWith('\n')
              ? '\n'
              : SEPARATOR;
    return { end, start: end, text: `${lead}${pulled.sourceText}\n` };
}

/**
 * Makes slot `slotId` of the live buffer `model` hold its text in `nodeText`
 * (see `pullEdit`), as one undo step through the buffer's shared document, so
 * in a session it is the puller's edit. Returns the refusal, if any.
 */
export function pullSlot(
    model: editor.ITextModel,
    nodeText: string,
    slotId: string,
): PullRefusal | null {
    const edit = pullEdit(model.getValue(), nodeText, slotId);
    if (edit === null || 'refused' in edit) {
        return edit;
    }
    const start = model.getPositionAt(edit.start);
    const end = model.getPositionAt(edit.end);
    applyAsOneUndoStep(model, [
        {
            range: {
                endColumn: end.column,
                endLineNumber: end.lineNumber,
                startColumn: start.column,
                startLineNumber: start.lineNumber,
            },
            text: edit.text,
        },
    ]);
    return null;
}
