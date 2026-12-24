import { HOLE_AHEAD } from './holes';
import { type Guarded, put, type TextEdit } from './marks';
import { tokenize } from './tokens';

/**
 * What typing `/` or `*` after a `/` starts, or ends: a comment. Code that one
 * on the line would take in moves to the next line.
 */
export function waysToComment(source: string, { from, text }: TextEdit) {
    const tokens = tokenize(source);
    const at = tokens.find(({ end, start }) => start < from && from <= end);
    const isClosing =
        text === '/' &&
        at?.text.startsWith('/*') &&
        from - 1 > at.start + 1 &&
        source.startsWith('**/', from - 1);
    if (isClosing) {
        return [put(source, { from, text, to: from + 2 })];
    }
    const isInMark = at?.kind === 'comment' && from === at.start + 1;
    const isAfterSlash = at?.kind === 'punct' && at.text === '/';
    if (!isAfterSlash && !(isInMark && text === '*')) {
        return [];
    }
    const hole = HOLE_AHEAD.exec(source.slice(from))?.[0].length ?? 0;
    const to = from + (isInMark ? 1 : hole);
    const edit = { from, text, to };
    return text === '*'
        ? [put(source, edit, '*/')]
        : text === '/'
          ? [put(source, edit), put(source, edit, '\n')]
          : [];
}

/**
 * What deleting one character of the marks of a comment between `/*` and its
 * end does: it steps past the mark, or takes both where they hold nothing.
 */
export function waysToUncomment(source: string, at: number): Guarded[] {
    const comment = tokenize(source).find(
        ({ end, start, text }) =>
            text.startsWith('/*') && start <= at && at < end,
    );
    if (!comment?.closed) {
        return [];
    }
    const { end, start } = comment;
    if (end - start === 4) {
        return [put(source, { from: start, text: '', to: end })];
    }
    return at < start + 2
        ? [{ caret: start, text: source }]
        : at >= end - 2
          ? [{ caret: end - 2, text: source }]
          : [];
}
