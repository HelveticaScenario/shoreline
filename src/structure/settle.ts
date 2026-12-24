import type { TextEdit } from './marks';
import { parses, typeInPatch } from './typing';

/** An edit an editor has made, and where it left the caret. */
export interface MadeEdit {
    readonly before: string;
    readonly after: string;
    /** In offsets of `before`, in any order. */
    readonly changes: readonly TextEdit[];
    readonly carets: readonly number[];
}

export interface Settled {
    readonly text: string;
    /** The selections to show, or null to leave them. */
    readonly selections: readonly (readonly [number, number])[] | null;
    /** Whether the edit was taken back. */
    readonly isRefused: boolean;
}

/**
 * What the text becomes after an edit an editor has made: completed so that it
 * parses, or left as made where nothing completes it. A paste that leaves code
 * which does not parse is taken back.
 */
export function settleEdit(edit: MadeEdit): Settled {
    const { after, before } = edit;
    const changes = [...edit.changes].sort((a, b) => a.from - b.from);
    const keep = { isRefused: false, selections: null, text: after };
    if (!isTyped(changes, edit.carets) && parses(after)) {
        return keep;
    }
    const made = typeEach(before, changes);
    if (made) {
        return made.text === after ? keep : { ...made, isRefused: false };
    }
    if (parses(after) || !parses(before)) {
        return keep;
    }
    return {
        isRefused: true,
        selections: changes.map(({ from, text, to }) =>
            text === '' && to - from > 1 ? [from, to] : [to, to],
        ),
        text: before,
    };
}

/** Whether each caret made one of the changes, all of them the same. */
function isTyped(
    changes: readonly TextEdit[],
    carets: readonly number[],
): boolean {
    let shift = 0;
    const ends = changes.map(({ from, text, to }) => {
        const end = from + text.length + shift;
        shift += text.length - (to - from);
        return end;
    });
    const sorted = carets.toSorted((a, b) => a - b);
    return (
        changes.every(({ text }) => text === changes[0].text) &&
        sorted.length === ends.length &&
        ends.every((end, i) => end === sorted[i])
    );
}

/** Makes changes one at a time, each completed. */
function typeEach(
    source: string,
    changes: readonly TextEdit[],
): Omit<Settled, 'isRefused'> | null {
    let text = source;
    let carets: number[] = [];
    for (const change of changes.toReversed()) {
        const made = typeInPatch(text, change);
        if (!made) {
            return null;
        }
        const growth = made.text.length - text.length;
        carets = [made.caret, ...carets.map((caret) => caret + growth)];
        ({ text } = made);
    }
    return { selections: carets.map((caret) => [caret, caret]), text };
}

/** The one change that turns `before` into `after`. */
export function changeBetween(before: string, after: string): TextEdit {
    const most = Math.min(before.length, after.length);
    let from = 0;
    while (from < most && before[from] === after[from]) {
        from += 1;
    }
    let same = 0;
    while (
        same < most - from &&
        before[before.length - 1 - same] === after[after.length - 1 - same]
    ) {
        same += 1;
    }
    return {
        from,
        text: after.slice(from, after.length - same),
        to: before.length - same,
    };
}
