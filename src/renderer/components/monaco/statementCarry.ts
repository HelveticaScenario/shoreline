/** Carries places in the statements of one text of a patch onto another. */
import {
    buildPatchDocumentTree,
    offsetAfter,
    parseShoreline,
    type PatchDocumentTree,
    type SourceEdit,
    type SourceSpan,
    tokenEdits,
} from '@shoreline/lang';

type Statement = PatchDocumentTree['slots'][number];

/** A patch as it reads at one moment, parsed when its statements are needed. */
export class PatchText {
    private parsed: readonly Statement[] | null = null;

    constructor(readonly text: string) {}

    get statements(): readonly Statement[] {
        this.parsed ??= buildPatchDocumentTree(parseShoreline(this.text)).slots;
        return this.parsed;
    }

    statementAt(offset: number): Statement | undefined {
        return this.statements.find(
            ({ span }) => span.start <= offset && offset < span.end,
        );
    }
}

/** `text` with every quote the same. */
export const anyQuotes = (text: string) => text.replace(/["`]/g, "'");

/** `text` without the quotes, spacing and commas a formatter chooses. */
const unformatted = (text: string) =>
    anyQuotes(text)
        .replace(/,(?=\s*[)\]}])/g, '')
        .replace(/\s+/g, ' ')
        .replace(/ ?(\W) ?/g, '$1')
        .replace(/;$/, '');

/**
 * What a statement declares or calls. Its id also counts the statements like
 * it above, which changes as they come and go.
 */
const keyOf = ({ id }: Statement) =>
    id.replace(/^broken:\d+$/, 'broken').replace(/#\d+$/, '');

function groupBy<T>(items: readonly T[], keyOfItem: (item: T) => string) {
    const groups = new Map<string, T[]>();
    for (const item of items) {
        const key = keyOfItem(item);
        const group = groups.get(key);
        if (group) {
            group.push(item);
        } else {
            groups.set(key, [item]);
        }
    }
    return groups;
}

/** Places known to be the same in two texts. */
export interface KnownPlace {
    before: number;
    after: number;
}

/**
 * Which statement of `after` each statement of `before` is. One that holds a
 * known place is the one holding it in the other text. Of the rest that share
 * a key, those that read the same are paired when both texts hold as many of
 * them, and a single one left over in the same place in both was edited. Any
 * other has no pair, since it could be one of several or none.
 *
 * With `isFollowed`, places in `before` were followed until they were lost, so
 * a statement with none left may be gone: it must read the same or have a name.
 */
function pairStatements(
    before: PatchText,
    after: PatchText,
    known: readonly KnownPlace[],
    isFollowed: boolean,
): Map<Statement, Statement> {
    const pairs = new Map<Statement, Statement>();
    const taken = new Set<Statement>();
    const unclear = new Set<Statement>();
    for (const place of known) {
        const from = before.statementAt(place.before);
        const to = after.statementAt(place.after);
        if (!from || !to || pairs.get(from) === to) {
            continue;
        }
        if (pairs.has(from) || taken.has(to)) {
            unclear.add(from);
        }
        pairs.set(from, to);
        taken.add(to);
    }
    const free = groupBy(
        after.statements.filter((statement) => !taken.has(statement)),
        keyOf,
    );
    const groups = groupBy(
        before.statements.filter((statement) => !pairs.has(statement)),
        keyOf,
    );
    for (const [key, group] of groups) {
        const others = free.get(key) ?? [];
        const sameText = groupBy(others, (s) => unformatted(s.sourceText));
        const rest = new Set(group);
        const restOfOthers = new Set(others);
        for (const [text, same] of groupBy(group, (s) =>
            unformatted(s.sourceText),
        )) {
            const matches = sameText.get(text) ?? [];
            if (matches.length === same.length) {
                for (const [i, statement] of same.entries()) {
                    pairs.set(statement, matches[i]);
                    rest.delete(statement);
                    restOfOthers.delete(matches[i]);
                }
            }
        }
        const [from] = rest;
        const [to] = restOfOthers;
        if (
            rest.size === 1 &&
            restOfOthers.size === 1 &&
            group.indexOf(from) === others.indexOf(to) &&
            (!isFollowed || from.name !== null)
        ) {
            pairs.set(from, to);
        }
    }
    for (const statement of unclear) {
        pairs.delete(statement);
    }
    return pairs;
}

/** Where a span of one text is in another. */
interface CarriedSpan extends SourceSpan {
    /** Whether its whole statement reads the same in both. */
    isInSameText: boolean;
}

/** Finds a span of one text in another, or null when it is not there. */
type Carry = (span: SourceSpan) => CarriedSpan | null;

/** The edits between two statements, kept while the same two are compared. */
const editsTo = new WeakMap<
    Statement,
    { to: Statement; edits: SourceEdit[] }
>();

function editsBetween(from: Statement, to: Statement): SourceEdit[] {
    let found = editsTo.get(from);
    if (found?.to !== to) {
        found = {
            edits: tokenEdits(
                anyQuotes(from.sourceText),
                anyQuotes(to.sourceText),
            ),
            to,
        };
        editsTo.set(from, found);
    }
    return found.edits;
}

/**
 * Carries spans of pattern text in `before` onto `after`. A span whose ends or
 * whose literal's quotes are gone has no place, nor has one in a statement
 * without a sure pair (`pairStatements`).
 */
export function carryBetween(
    before: PatchText,
    after: PatchText,
    known: readonly KnownPlace[],
    isFollowed: boolean,
): Carry {
    const pairs = pairStatements(before, after, known, isFollowed);
    return ({ end, start }) => {
        const from = before.statementAt(start);
        const to = from && pairs.get(from);
        if (!to) {
            return null;
        }
        const text = anyQuotes(from.sourceText);
        const edits = editsBetween(from, to);
        const at = (offset: number) => {
            const carried = offset < 0 ? null : offsetAfter(edits, offset);
            return carried === null ? null : to.span.start + carried;
        };
        const first = start - from.span.start;
        const last = end - 1 - from.span.start;
        const newStart = at(first);
        const newLast = at(last);
        return newStart === null ||
            newLast === null ||
            at(text.lastIndexOf("'", first - 1)) === null ||
            at(text.indexOf("'", last + 1)) === null
            ? null
            : {
                  end: newLast + 1,
                  isInSameText:
                      unformatted(from.sourceText) ===
                      unformatted(to.sourceText),
                  start: newStart,
              };
    };
}
