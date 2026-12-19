import type { PatchSlotNode } from '@shoreline/lang';
import { slotChanges } from './historySlots';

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
export const isStable = (slot: PatchSlotNode): boolean =>
    !slot.id.startsWith('broken:') &&
    !/#\d+$/.test(slot.id) &&
    (slot.name !== null || slot.kind === 'globalSetting');

/** The slots of `text` history compares, in order. */
export const slotsIn = (text: string): PatchSlotNode[] =>
    slotChanges(text, '').before;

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
 * before the nearest later one, else at the end, a blank line apart. Null
 * when the node has no such slot or the buffer's already matches; inserting
 * into a buffer with a slot that doesn't parse is refused, as its slots
 * can't be placed.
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

const isBlank = (text: string): boolean => text.trim() === '';

/**
 * The one edit that takes slot `slotId` out of the buffer: its lines, when
 * it has them to itself, with a blank line it would leave beside another
 * (or at the top) or else its text alone. Null when the buffer has no stable
 * slot of that id.
 */
export function removeSlotEdit(
    liveText: string,
    slotId: string,
): PullTextEdit | null {
    const slot = slotsIn(liveText).find(
        (candidate) => candidate.id === slotId && isStable(candidate),
    );
    if (!slot) {
        return null;
    }
    const lineStart = liveText.lastIndexOf('\n', slot.span.start - 1) + 1;
    const newline = liveText.indexOf('\n', slot.span.end);
    const lineEnd = newline === -1 ? liveText.length : newline;
    const rest = liveText.slice(slot.span.end, lineEnd).trim();
    const ownLines =
        isBlank(liveText.slice(lineStart, slot.span.start)) &&
        (rest === '' || rest.startsWith('//'));
    if (!ownLines) {
        return { end: slot.span.end, start: slot.span.start, text: '' };
    }
    let end = newline === -1 ? liveText.length : newline + 1;
    const blankBefore =
        lineStart === 0 || liveText.slice(0, lineStart).endsWith('\n\n');
    if (blankBefore && liveText[end] === '\n') {
        end++;
    }
    return { end, start: lineStart, text: '' };
}

/** `text` with `edit` made. */
export const applyEdit = (text: string, edit: PullTextEdit): string =>
    text.slice(0, edit.start) + edit.text + text.slice(edit.end);
