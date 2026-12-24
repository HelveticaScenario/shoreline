import type { TextEdit } from './marks';
import type { Span } from './parser';
import { changeBetween } from './settle';
import { completeEdit, parses, piecesOf } from './typing';

/** Text that reads as something else, until it is mended. */
interface Break {
    /** Where it is in the text as written. */
    readonly start: number;
    readonly end: number;
    /** Where what it reads as is in the readable text. */
    readonly from: number;
    readonly to: number;
    /** Whether what it reads as only completes it. */
    readonly isCompleted: boolean;
    /** Everyone who wrote in it since it broke. */
    readonly authors: readonly string[];
}

/** Text that does not parse, and someone who wrote in it. */
export interface Broken {
    readonly author: string;
    /** The 1-based line it is on. */
    readonly line: number;
    /** Where what it reads as is in the readable text. */
    readonly span: Span;
}

/** An edit of the written text, or of what it reads as. */
interface Change {
    readonly at: number;
    readonly until: number;
    readonly length: number;
}

const changeOf = ({ from, text, to }: TextEdit): Change => ({
    at: from,
    length: text.length,
    until: to,
});

/**
 * Text that several performers write, and what it reads as: the same, except
 * that what does not parse is completed, or reads as it did before it broke.
 * Each stretch that does not parse stands alone, so no one's edits elsewhere
 * wait for it.
 */
export class ReadableText {
    private breaks: readonly Break[] = [];
    private read: string;
    private lastAuthor: string;
    /** Who left a text broken that never parsed. */
    private breaker: string | null = null;

    constructor(
        private written: string,
        author: string,
    ) {
        this.read = written;
        this.lastAuthor = author;
    }

    get text(): string {
        return this.written;
    }

    get readable(): string {
        return this.read;
    }

    /** All text that does not parse, once for everyone who wrote in it. */
    get broken(): readonly Broken[] {
        const lineAt = (at: number) =>
            this.written.slice(0, at).split('\n').length;
        return this.breaker === null
            ? this.breaks.flatMap(({ authors, from, start, to }) =>
                  authors.map((author) => ({
                      author,
                      line: lineAt(start),
                      span: { end: to, start: from },
                  })),
              )
            : [
                  {
                      author: this.breaker,
                      line: 1,
                      span: { end: this.read.length, start: 0 },
                  },
              ];
    }

    /** Takes `text` as the text after an edit by `author`. */
    edit(text: string, author: string): void {
        const change = changeBetween(this.written, text);
        const before = this.written;
        this.written = text;
        const isWhole = parses(text);
        if (isWhole || !parses(this.read)) {
            this.breaks = [];
            this.read = text;
            this.breaker = isWhole ? null : (this.breaker ?? author);
        } else {
            const { breaks, read } = this;
            this.breakWith(change, before, author);
            this.readWhatParses();
            const end = change.from + change.text.length;
            const isBroken = this.breaks.some(
                (b) => b.start <= end && change.from <= b.end,
            );
            if (isBroken) {
                const left = { breaks: this.breaks, read: this.read };
                [this.breaks, this.read] = [breaks, read];
                if (this.completeWith(change, author)) {
                    this.readWhatParses();
                } else {
                    [this.breaks, this.read] = [left.breaks, left.read];
                }
            }
        }
        this.lastAuthor = author;
    }

    /**
     * The edit that completes the first text that only lacks an ending, and
     * whose it is, or null if there is none.
     */
    get completion(): { author: string; edit: TextEdit } | null {
        const found = this.breaks.find(({ isCompleted }) => isCompleted);
        return found
            ? {
                  author: found.authors[0],
                  edit: {
                      from: found.start,
                      text: this.read.slice(found.from, found.to),
                      to: found.end,
                  },
              }
            : null;
    }

    /**
     * Makes an edit in both texts, completed in the readable one. What is
     * typed at text that does not parse is part of it instead.
     */
    private completeWith(change: TextEdit, author: string): boolean {
        const touched = this.breaks.filter(
            ({ end, start }) => start <= change.to && change.from <= end,
        );
        const isWriting = change.from === change.to;
        if (
            touched.length > 1 ||
            (isWriting && touched.some((b) => !b.isCompleted))
        ) {
            return false;
        }
        // An edit goes before or after what completes the text. Where it could
        // be either, whoever left the text broken writes on before it.
        const [near] = touched;
        const sides: { isAfter: boolean; shift: number }[] = near
            ? [
                  ...(change.to <= near.start
                      ? [{ isAfter: false, shift: near.from - near.start }]
                      : []),
                  ...(change.from >= near.end
                      ? [{ isAfter: true, shift: near.to - near.end }]
                      : []),
              ]
            : [{ isAfter: false, shift: this.shiftAt(change.from) }];
        if (author !== this.lastAuthor) {
            sides.reverse();
        }
        for (const { isAfter, shift } of sides) {
            const { text } = change;
            const at = { from: change.from + shift, to: change.to + shift };
            const plain =
                this.read.slice(0, at.from) + text + this.read.slice(at.to);
            const made = parses(plain)
                ? plain
                : completeEdit(this.read, { ...at, text })?.text;
            if (made !== undefined) {
                const isBefore = (b: Break) =>
                    b === near ? isAfter : b.end < change.from;
                const by = text.length - (change.to - change.from);
                this.breaks = this.breaks.map((b) =>
                    isBefore(b) ? b : moved(b, by, by),
                );
                this.read = plain;
                this.complete(made, near?.authors ?? [author]);
                return true;
            }
        }
        return false;
    }

    /** Takes `made` as what the text reads as, which completes it. */
    private complete(made: string, authors: readonly string[]): void {
        if (made === this.read) {
            return;
        }
        const { at, length, until } = changeOf(changeBetween(this.read, made));
        const by = length - (until - at);
        const before = this.breaks.filter(({ to }) => to < at);
        const after = this.breaks.filter(({ from }) => from > until);
        const within = this.breaks.filter(
            (b) => !before.includes(b) && !after.includes(b),
        );
        const from = Math.min(at, ...within.map((b) => b.from));
        const to = Math.max(until, ...within.map((b) => b.to));
        const start = from - this.shiftBefore(before);
        const end = to - this.shiftBefore([...before, ...within]);
        this.breaks = [
            ...before,
            {
                authors: unique([
                    ...authors,
                    ...within.flatMap((b) => b.authors),
                ]),
                end,
                from,
                isCompleted: within.every((b) => b.isCompleted),
                start,
                to: to + by,
            },
            ...after.map((b) => moved(b, 0, by)),
        ];
        this.read = made;
    }

    /** Leaves the readable text as it was where the edit is. */
    private breakWith(edit: TextEdit, written: string, author: string): void {
        const { at, length, until } = changeOf(edit);
        const by = length - (until - at);
        const before = this.breaks.filter(({ end }) => end < at);
        const after = this.breaks.filter(({ start }) => start > until);
        const within = this.breaks.filter(
            (b) => !before.includes(b) && !after.includes(b),
        );
        const start = Math.min(at, ...within.map((b) => b.start));
        const end = Math.max(until, ...within.map((b) => b.end));
        this.breaks = [
            ...before,
            {
                authors: unique([...within.flatMap((b) => b.authors), author]),
                end: Math.min(end, written.length) + by,
                from: start + this.shiftBefore(before),
                isCompleted: false,
                start,
                to: end + this.shiftBefore([...before, ...within]),
            },
            ...after.map((b) => moved(b, by, 0)),
        ];
    }

    private readWhatParses(): void {
        // From the end, as reading one moves those after it.
        for (const each of this.breaks.toReversed()) {
            this.readAsWritten([each]);
        }
        for (const together of this.byStatement().toReversed()) {
            this.readAsWritten(together);
        }
    }

    /** The breaks in each statement that has several. */
    private byStatement(): (readonly Break[])[] {
        if (this.breaks.length < 2) {
            return [];
        }
        const starts = piecesOf(this.read).map(({ start }) => start);
        const groups: Break[][] = [];
        for (const each of this.breaks) {
            const last = groups.at(-1)?.at(-1);
            const isApart = starts.some(
                (at) => last && last.to < at && at <= each.from,
            );
            if (last && !isApart) {
                groups.at(-1)!.push(each);
            } else {
                groups.push([each]);
            }
        }
        return groups.filter(({ length }) => length > 1);
    }

    /** Reads breaks as written, if the readable text still parses then. */
    private readAsWritten(found: readonly Break[]): void {
        let made = this.read;
        for (const { end, from, start, to } of found.toReversed()) {
            const text = this.written.slice(start, end);
            made = made.slice(0, from) + text + made.slice(to);
        }
        if (!parses(made)) {
            return;
        }
        let by = 0;
        this.breaks = this.breaks.flatMap((b) => {
            if (found.includes(b)) {
                by += b.end - b.start - (b.to - b.from);
                return [];
            }
            return [by === 0 ? b : moved(b, 0, by)];
        });
        this.read = made;
    }

    private shiftAt = (at: number) =>
        this.shiftBefore(this.breaks.filter(({ end }) => end < at));

    /** How much further into the readable text code past `breaks` is. */
    private shiftBefore = (breaks: readonly Break[]) =>
        breaks.reduce((sum, b) => sum + (b.to - b.from) - (b.end - b.start), 0);
}

const unique = (names: readonly string[]) => [...new Set(names)];

const moved = (b: Break, written: number, read: number): Break => ({
    ...b,
    end: b.end + written,
    from: b.from + read,
    start: b.start + written,
    to: b.to + read,
});
