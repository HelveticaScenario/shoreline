import * as Y from 'yjs';

const AUTHOR = 'author';

/** A session buffer as one performer left it. */
export interface AuthorView {
    readonly text: string;
    /**
     * Where a live buffer span's `side` sits in `text`: a span maps to the
     * view text between its first and last live characters, so text only the
     * view holds at its edges lies outside it.
     */
    readonly fromLive: (offset: number, side: 'start' | 'end') => number;
}

/** One character of the buffer, and which versions of the buffer hold it. */
interface Char {
    readonly text: string;
    /** In the shared buffer. */
    readonly live: boolean;
    /** In the buffer as it last parsed whole. */
    readonly base: boolean;
    /** In the buffer as the view's author left it. */
    view: boolean;
    /** The latest edit that typed or deleted it, or -1. */
    readonly lastEdit: number;
    readonly byAuthor: boolean;
    readonly byOthers: boolean;
}

/** Characters that run together into one name, number or note. */
const WORD = /[\w$.#]/;

/**
 * Every edit of a session buffer since the buffer last parsed whole, by
 * author, so the host can rebuild it as one performer left it, without every
 * other performer's later edits. The shared document keeps the text these
 * edits deleted in its place, so a view is read from it directly. An edit
 * that leaves the buffer parsing whole forgets every edit, itself included,
 * so no view ever goes back past a state that parsed.
 */
export class PeerEditHistory {
    private readonly undo: Y.UndoManager;

    /**
     * `authorOf` names the author of a transaction's origin, or null for
     * changes no performer typed (disk syncs, committed control edits), which
     * stay in every view. `parsesWhole` says whether text parses whole.
     */
    constructor(
        private readonly text: Y.Text,
        trackedOrigins: readonly unknown[],
        authorOf: (origin: unknown) => string | null,
        parsesWhole: (text: string) => boolean,
    ) {
        this.undo = new Y.UndoManager(text, {
            captureTimeout: 0,
            captureTransaction: (tr) => authorOf(tr.origin) !== null,
            trackedOrigins: new Set([...trackedOrigins, Object]),
        });
        this.undo.on('stack-item-added', ({ origin, stackItem }) => {
            if (parsesWhole(text.toJSON())) {
                this.undo.clear();
            } else {
                stackItem.meta.set(AUTHOR, authorOf(origin));
            }
        });
    }

    /**
     * The buffer without the edits others made since it last parsed whole, or
     * null when nobody but `author` edited it since. A value both `author`
     * and someone else edited goes to whoever edited it last: as it reads
     * live when that is `author`, otherwise as it was when the buffer parsed.
     */
    viewOf(author: string): AuthorView | null {
        const edits = this.undo.undoStack;
        if (edits.every((edit) => edit.meta.get(AUTHOR) === author)) {
            return null;
        }
        const chars = this.charsFor(author);
        for (const shared of sharedValues(chars)) {
            const last = Math.max(...shared.map((c) => c.lastEdit));
            const own = edits[last].meta.get(AUTHOR) === author;
            for (const c of shared) {
                c.view = own ? c.live : c.base;
            }
        }
        const starts: number[] = [];
        const ends = [0];
        let text = '';
        for (const c of chars) {
            if (c.live) {
                starts.push(text.length);
            }
            if (c.view) {
                text += c.text;
            }
            if (c.live) {
                ends.push(text.length);
            }
        }
        starts.push(text.length);
        const at = (offset: number) =>
            Math.max(0, Math.min(offset, starts.length - 1));
        return {
            fromLive: (offset, side) =>
                (side === 'start' ? starts : ends)[at(offset)],
            text,
        };
    }

    /** The buffer's characters in order, with those the edits deleted. */
    private charsFor(author: string): Char[] {
        const edits = this.undo.undoStack;
        const typedIn = editsByCharacter(edits, 'insertions');
        const deletedIn = editsByCharacter(edits, 'deletions');
        const chars: Char[] = [];
        for (let item = this.text._start; item; item = item.right) {
            if (!(item.content instanceof Y.ContentString)) {
                continue;
            }
            const { client, clock } = item.id;
            for (let i = 0; i < item.length; i++) {
                const id = `${client}:${clock + i}`;
                const typed = typedIn.get(id) ?? -1;
                const deleted = item.deleted ? (deletedIn.get(id) ?? -1) : -1;
                if (item.deleted && deleted === -1) {
                    continue;
                }
                const authors = [typed, deleted]
                    .filter((edit) => edit !== -1)
                    .map((edit) => edits[edit].meta.get(AUTHOR) === author);
                chars.push({
                    base: typed === -1,
                    byAuthor: authors.includes(true),
                    byOthers: authors.includes(false),
                    lastEdit: Math.max(typed, deleted),
                    live: !item.deleted,
                    text: item.content.str[i],
                    view:
                        (typed === -1 ||
                            edits[typed].meta.get(AUTHOR) === author) &&
                        (deleted === -1 ||
                            edits[deleted].meta.get(AUTHOR) !== author),
                });
            }
        }
        return chars;
    }

    destroy(): void {
        this.undo.destroy();
    }
}

/** The edit in `edits` that made `change` to each character, by character id. */
function editsByCharacter(
    edits: Y.UndoManager['undoStack'],
    change: 'insertions' | 'deletions',
): Map<string, number> {
    const out = new Map<string, number>();
    edits.forEach((edit, index) => {
        edit[change].clients.forEach((ranges, client) => {
            for (const { clock, len } of ranges) {
                for (let i = 0; i < len; i++) {
                    out.set(`${client}:${clock + i}`, index);
                }
            }
        });
    });
    return out;
}

/**
 * The runs of characters that hold one value both the author and someone
 * else edited: a word with edits of both, or a stretch of edited text where
 * the author replaced what someone else put in place of the original. Runs
 * that overlap hold one value between them.
 */
function sharedValues(chars: readonly Char[]): Char[][] {
    const edited = (c: Char) => c.byAuthor || c.byOthers;
    const word = (c: Char) => WORD.test(c.text);
    const runs = (joined: (a: Char, b: Char) => boolean) => {
        const out: Char[][] = [];
        chars.forEach((c, i) => {
            if (i > 0 && joined(chars[i - 1], c)) {
                out.at(-1)!.push(c);
            } else {
                out.push([c]);
            }
        });
        return out;
    };
    const words = runs((a, b) => word(a) && word(b)).filter(
        (run) =>
            run.some((c) => c.byAuthor) &&
            run.some((c) => c.byOthers) &&
            word(run[0]),
    );
    const replaced = runs((a, b) => edited(a) && edited(b)).filter(
        (run) =>
            run.some((c) => c.byAuthor && c.byOthers && !c.base && !c.live) &&
            run.some((c) => c.base && c.byOthers) &&
            run.some((c) => c.live && c.byAuthor),
    );
    const position = new Map(chars.map((c, i) => [c, i]));
    const spans = [...words, ...replaced]
        .map((run) => {
            const start = position.get(run[0])!;
            return { end: start + run.length, start };
        })
        .toSorted((a, b) => a.start - b.start);
    const merged: { start: number; end: number }[] = [];
    for (const span of spans) {
        const last = merged.at(-1);
        if (last && span.start < last.end) {
            last.end = Math.max(last.end, span.end);
        } else {
            merged.push(span);
        }
    }
    return merged.map(({ end, start }) => chars.slice(start, end));
}
