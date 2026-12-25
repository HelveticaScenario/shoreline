import type { SourceSpan } from '@shoreline/lang';
import { simpleDiffString } from 'lib0/diff';
import type * as Y from 'yjs';

/** The last edit of a character: who typed or deleted it, and when. */
interface Edit {
    readonly seq: number;
    /** Null for a change no performer made. */
    readonly peerId: string | null;
}

interface Char {
    readonly text: string;
    live: boolean;
    /** Null while nobody has edited it since the log started. */
    edit: Edit | null;
}

/** A stretch of the log by its end characters, which later edits never move. */
export interface LogRange {
    readonly first: Char;
    readonly last: Char;
}

/** Characters that run together into one name, number or note. */
const WORD = /[\w$.#]/;

/**
 * Who last typed or deleted each character of a buffer. Deleted characters
 * keep their place, so text that is gone still has a last editor. Lookups
 * return undefined where nobody edited anything.
 */
export class EditLog {
    private chars: Char[];
    /** The index in `chars` of each live character, by its buffer offset. */
    private at: number[] = [];
    private seq = 0;

    constructor(private source: string) {
        this.chars = unedited(source);
        this.index();
    }

    /** The buffer's text after the last edit the log holds. */
    get text(): string {
        return this.source;
    }

    apply(
        delta: Y.YTextEvent['delta'],
        afterText: string,
        peerId: string | null,
    ): void {
        const edit: Edit = { peerId, seq: ++this.seq };
        const out: Char[] = [];
        let next = 0;
        let offset = 0;
        const copyTo = (liveOffset: number) => {
            const end = this.at[liveOffset] ?? this.chars.length;
            while (next < end) {
                out.push(this.chars[next++]);
            }
        };
        const remove = (count: number) => {
            for (let i = 0; i < count; i++) {
                copyTo(offset);
                const char = this.chars[next++];
                char.live = false;
                char.edit = edit;
                out.push(char);
                offset += 1;
            }
        };
        const insert = (text: string) => {
            copyTo(offset);
            for (const char of unedited(text)) {
                char.edit = edit;
                out.push(char);
            }
        };
        for (let i = 0; i < delta.length; i++) {
            const op = delta[i];
            if (op.retain !== undefined) {
                offset += op.retain;
                continue;
            }
            const pair = delta[i + 1];
            const inserted = op.insert ?? pair?.insert;
            const deleted = op.delete ?? pair?.delete;
            // A replacement edits only the characters it changes.
            if (typeof inserted === 'string' && deleted !== undefined) {
                const old = this.source.slice(offset, offset + deleted);
                const diff = simpleDiffString(old, inserted);
                const end = offset + deleted;
                offset += diff.index;
                remove(diff.remove);
                insert(diff.insert);
                offset = end;
                i += 1;
            } else if (typeof inserted === 'string') {
                insert(inserted);
            } else if (deleted !== undefined) {
                remove(deleted);
            }
        }
        copyTo(this.at.length);
        this.chars = out;
        this.source = afterText;
        this.index();
    }

    /** The log of the live text `span`, which must not be empty. */
    rangeOf(span: SourceSpan): LogRange {
        return {
            first: this.chars[this.at[span.start]],
            last: this.chars[this.at[span.end - 1]],
        };
    }

    /** Where what is left of `range` sits in the live text. */
    liveSpanOf(range: LogRange): SourceSpan {
        const { end, start } = this.indices(range);
        return { end: this.liveOffset(end), start: this.liveOffset(start) };
    }

    /**
     * The last editor of the live text `span`. Deleted text at its edges
     * counts where it ran on from the text inside, as the last digit of a
     * number does, or when nothing else in reach was edited.
     */
    editorOf(span: SourceSpan): string | null | undefined {
        const { end, start } = this.gap(span);
        if (span.start === span.end) {
            return this.lastEditor(start, end);
        }
        let from = this.at[span.start];
        let to = this.at[span.end - 1] + 1;
        while (from > start && this.runsOn(from - 1, from)) {
            from -= 1;
        }
        while (to < end && this.runsOn(to - 1, to)) {
            to += 1;
        }
        const inside = this.lastEditor(from, to);
        return inside === undefined ? this.lastEditor(start, end) : inside;
    }

    /**
     * Who took the call `.name` out of the live text at `span`: the last
     * editor of its name where the log still holds one, otherwise of any
     * text there.
     */
    removerOf(name: string, span: SourceSpan): string | null | undefined {
        const { end, start } = this.gap(span);
        const text = this.chars
            .slice(start, end)
            .map((c) => c.text)
            .join('');
        const call = text.lastIndexOf(`.${name}`);
        if (call !== -1) {
            const from = start + call;
            const editor = this.lastEditor(from, from + name.length + 1);
            if (editor !== undefined) {
                return editor;
            }
        }
        return this.lastEditor(start, end);
    }

    /** The last editor of anything in `range`, or of edited text touching it. */
    editorOfRange(range: LogRange): string | null | undefined {
        let { end, start } = this.indices(range);
        const editor = this.lastEditor(start, end);
        if (editor !== undefined) {
            return editor;
        }
        while (start > 0 && this.chars[start - 1].edit) {
            start -= 1;
        }
        while (end < this.chars.length && this.chars[end].edit) {
            end += 1;
        }
        return this.lastEditor(start, end);
    }

    /** Forgets every edit inside the live text of `spans`. */
    forget(spans: readonly SourceSpan[]): void {
        const dropped = new Set<Char>();
        for (const span of spans) {
            if (span.start === span.end) {
                continue;
            }
            const end = this.at[span.end - 1];
            for (let i = this.at[span.start]; i <= end; i++) {
                const char = this.chars[i];
                char.edit = null;
                if (!char.live) {
                    dropped.add(char);
                }
            }
        }
        this.chars = this.chars.filter((c) => !dropped.has(c));
        this.index();
    }

    private index(): void {
        this.at = [];
        this.chars.forEach((c, i) => {
            if (c.live) {
                this.at.push(i);
            }
        });
    }

    /** `span` in the log, with the deleted text at both its edges. */
    private gap(span: SourceSpan): SourceSpan {
        return {
            end: this.at[span.end] ?? this.chars.length,
            start: span.start === 0 ? 0 : this.at[span.start - 1] + 1,
        };
    }

    private indices(range: LogRange): SourceSpan {
        return {
            end: this.chars.indexOf(range.last) + 1,
            start: this.chars.indexOf(range.first),
        };
    }

    private liveOffset(index: number): number {
        const offset = this.at.findIndex((i) => i >= index);
        return offset === -1 ? this.at.length : offset;
    }

    private runsOn(a: number, b: number): boolean {
        return WORD.test(this.chars[a].text) && WORD.test(this.chars[b].text);
    }

    private lastEditor(start: number, end: number): string | null | undefined {
        let last: Edit | null = null;
        for (let i = start; i < end; i++) {
            const { edit } = this.chars[i];
            if (edit && (!last || edit.seq > last.seq)) {
                last = edit;
            }
        }
        return last?.peerId;
    }
}

function unedited(text: string): Char[] {
    const chars: Char[] = [];
    for (let i = 0; i < text.length; i++) {
        chars.push({ edit: null, live: true, text: text[i] });
    }
    return chars;
}
