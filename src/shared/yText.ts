import * as Y from 'yjs';

/**
 * Replaces `length` characters of `text` at `start` with `added`, which goes
 * right after what it was typed after, or what it replaces. What others deleted
 * there is then on the side it was on, if they undo that. What is typed in front
 * of code goes right before that, and what is not `isTyped` never does.
 */
export function replaceInText(
    text: Y.Text,
    start: number,
    length: number,
    added: string,
    isTyped = true,
): void {
    if (added !== '') {
        insertAfter(text, start + length, added, isTyped);
    }
    if (length > 0) {
        text.delete(start, length);
    }
}

const isWord = (char: string | undefined) => /^[\w$]$/.test(char ?? '');

/**
 * Writes `added` right after the character before `at`. Yjs puts text past all
 * that is deleted there, where only what goes on into the code after it belongs.
 */
function insertAfter(
    text: Y.Text,
    at: number,
    added: string,
    isTyped: boolean,
): void {
    const { doc } = text;
    const { item, rest } = itemBefore(text, at);
    const right = item ? item.right : text._start;
    const isNext = isTyped && startsNext(text, at, added);
    if (!doc || rest > 0 || !right?.deleted || isNext) {
        text.insert(at, added);
        return;
    }
    doc.transact((transaction) => {
        new Y.Item(
            Y.createID(doc.clientID, Y.getState(doc.store, doc.clientID)),
            item,
            item?.lastId ?? null,
            right,
            right.id,
            text,
            null,
            new Y.ContentString(added),
        ).integrate(transaction, 0);
        // Where Yjs remembers characters to be is no longer where they are.
        text._searchMarker?.splice(0);
    });
}

/**
 * Whether `added` is part of the code after `at`, and not of what is before: the
 * start of a word, what cannot end there, as `$abs(` or `2 *`, and what is put in
 * front of a line, as a comment mark is.
 */
function startsNext(text: Y.Text, at: number, added: string): boolean {
    const source = text.toJSON();
    const [before, after] = [source.slice(0, at), source.slice(at)];
    const isWordStart =
        isWord(added.at(-1)) &&
        isWord(after[0]) &&
        !(isWord(added[0]) && isWord(before.at(-1)));
    const isOpen =
        /[^\s\w$)\]}'"`,;]\s*$/.test(added) && /^\s*[\w$'"`([{]/.test(after);
    const isLineStart =
        !added.includes('\n') &&
        /(^|\n)[ \t]*$/.test(before) &&
        /^[ \t]*\S/.test(after);
    return isWordStart || isOpen || isLineStart;
}

/** The item with the character before `at`, and how much of it comes after. */
function itemBefore(
    text: Y.Text,
    at: number,
): { readonly item: Y.Item | null; readonly rest: number } {
    let item = at === 0 ? null : text._start;
    let end = 0;
    while (item) {
        end += item.deleted || !item.countable ? 0 : item.length;
        if (end >= at) {
            return { item, rest: end - at };
        }
        item = item.right;
    }
    return { item: null, rest: 0 };
}
