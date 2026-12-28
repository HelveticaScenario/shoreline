import {
    entriesIn,
    oncePer,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { Change, State } from './changes';
import { readPatch } from './patches';

/** What someone can move or rename: a statement, a method or an entry of a list. */
export interface Item extends SourceSpan {
    readonly kind: 'entry' | 'method' | 'statement';
    readonly code: string;
    /** The name that it starts with, or all of it if it has none. */
    readonly head: SourceSpan;
    /** The one that it is in, or null for a statement. */
    readonly within: Item | null;
    readonly slot: PatchSlotNode;
}

function statementOf(slot: PatchSlotNode): Item {
    const { sourceText, span } = slot;
    const { start } = span;
    const [name] = /^\$?[\w$]*/.exec(sourceText)!;
    return {
        code: sourceText,
        end: start + sourceText.length,
        // A new name alone leaves it the statement that it is.
        head: { end: start + name.length + 1, start },
        kind: 'statement',
        slot,
        start,
        within: null,
    };
}

const readItems = oncePer(({ slots, source }: PatchDocumentTree): Item[] => {
    const statements = slots.map(statementOf);
    const found: Item[] = [];
    const around: Item[] = [];
    const add = (item: Item) => {
        around.push(item);
        found.push(item);
    };
    let k = 0;
    const open = (start: number) => {
        while (k < statements.length && statements[k].start <= start) {
            around.length = 0;
            add(statements[k]);
            k++;
        }
        while (around.length > 0 && around.at(-1)!.end <= start) {
            around.pop();
        }
    };
    for (const { end, isMethod, name, start } of entriesIn(source)) {
        open(start);
        const within = around.at(-1);
        if (within) {
            add({
                code: source.slice(start, end),
                end,
                head: name ?? { end, start },
                kind: isMethod ? 'method' : 'entry',
                slot: within.slot,
                start,
                within,
            });
        }
    }
    open(source.length);
    return found;
});

/** Every item of a text in order, each before those in it. */
export const itemsIn = (source: string): readonly Item[] =>
    readItems(readPatch(source).tree);

/** An item that plays, and the change that takes it away. */
export interface Gone {
    readonly change: Change;
    readonly item: Item;
    /** Whether that takes one away that it is in. */
    readonly isInside: boolean;
}

/** The items that play and that a change takes away. */
export const goneFrom = oncePer(({ changes, playing }: State): Gone[] => {
    const deletions = changes.filter(({ from, to }) => from < to);
    const takes = ({ from, to }: Change, { head }: Item) =>
        from <= head.start && head.end <= to;
    const items = deletions.length > 0 ? itemsIn(playing) : [];
    let k = 0;
    return items.flatMap((item) => {
        while (k < deletions.length && deletions[k].to <= item.head.start) {
            k++;
        }
        const change = deletions.at(k);
        if (!change || !takes(change, item)) {
            return [];
        }
        let { within } = item;
        while (within && !takes(change, within)) {
            within = within.within;
        }
        return [{ change, isInside: within !== null, item }];
    });
});

/**
 * An item that plays and that a change takes away, or that is somewhere else than
 * the changes have it, followed since.
 */
export interface Followed {
    /** Where it plays. */
    readonly from: number;
    readonly to: number;
    readonly kind: Item['kind'];
    /** Where it is in the text everyone sees, or null if it is nowhere. */
    readonly at: SourceSpan | null;
    /** What it was when it was last there. */
    readonly code: string;
    /** Who took it from where someone had moved it, if it is nowhere. */
    readonly by: string | null;
}

/** What plays, what differs from it, and where what that takes away is. */
export interface Tracked extends State {
    readonly followed: readonly Followed[];
}
