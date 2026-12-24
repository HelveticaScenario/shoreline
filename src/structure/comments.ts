import type { Sort } from './kinds';
import { node, type Syntax, walk } from './syntax';
import type { Token } from './tokens';

export interface Fragment {
    readonly members: readonly Syntax[];
    /** Whether all of the text was read, with nothing missing. */
    readonly isWhole: boolean;
}

type ReadMembers = (source: string, sort: Sort) => Fragment;

const LINE = /^\/\/ ?/;

/**
 * What comments stand for among members of `sort`: code that could stand
 * there is a member that is off, and every other line is a note.
 */
export function readComments(
    comments: readonly Token[],
    sort: Sort,
    read: ReadMembers,
): Syntax[] {
    const out: Syntax[] = [];
    let i = 0;
    while (i < comments.length) {
        const { breaks, closed, text } = comments[i];
        const gap = breaks > 1;
        if (!text.startsWith('//')) {
            const value = closed ? text : `${text}*/`;
            out.push({ ...node('note', value), gap });
            i += 1;
            continue;
        }
        let end = i + 1;
        while (
            comments[end]?.breaks === 1 &&
            comments[end].text.startsWith('//')
        ) {
            end += 1;
        }
        const lines = comments
            .slice(i, end)
            .map((comment) => comment.text.replace(LINE, ''));
        const { count, members } = codeIn(lines, sort, read);
        if (count > 0) {
            out.push(
                ...members.map((member, m) => ({
                    ...member,
                    gap: m === 0 ? gap : member.gap,
                    off: member.kind !== 'note',
                })),
            );
        } else {
            out.push({ ...node('note', text.trimEnd()), gap });
        }
        i += Math.max(count, 1);
    }
    return out;
}

/** The code at the start of `lines`, and how many lines it takes. */
function codeIn(
    lines: readonly string[],
    sort: Sort,
    read: ReadMembers,
): { count: number; members: readonly Syntax[] } {
    if (!couldStart(lines[0], sort)) {
        return { count: 0, members: [] };
    }
    for (let count = lines.length; count > 0; count -= 1) {
        const text = lines.slice(0, count).join('\n');
        const { isWhole, members } = read(text, sort);
        if (isWhole && members.length > 0 && looksLikeCode(text, members)) {
            return { count, members };
        }
    }
    return { count: 0, members: [] };
}

function couldStart(line: string, sort: Sort): boolean {
    return sort === 'step'
        ? /^\s*(?:\.|\/[/*])/.test(line)
        : /^\s*[\p{ID_Start}\d$_'"`([{!./+-]/u.test(line);
}

/**
 * Tells code from prose that happens to parse, such as `see below`. A comma or
 * semicolon at the end marks code that has nothing else to tell it by.
 */
function looksLikeCode(text: string, members: readonly Syntax[]): boolean {
    const code = members.filter(({ kind }) => kind !== 'note');
    return (
        code.length > 0 &&
        (/[,;]\s*$/.test(text) || code.every((member) => isTelling(member)))
    );
}

/** Whether `member` holds something prose does not. */
export function isTelling(member: Syntax): boolean {
    if (member.kind === 'decl' || member.kind === 'method') {
        return true;
    }
    return [...walk(member)].some(({ kind }) =>
        ['call', 'method', 'pattern', 'prop'].includes(kind),
    );
}
