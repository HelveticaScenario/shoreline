/** Carries places in the statements of one text of a patch onto another. */
import {
    buildPatchDocumentTree,
    canonicalFingerprint,
    diffEdit,
    growth,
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

/** What a statement says, however it is formatted. */
const readingOf = ({ node, sourceText }: Statement): string =>
    (node && canonicalFingerprint(node)) ??
    anyQuotes(sourceText).replace(/\s+/g, ' ');

const isSameText = (a: Statement, b: Statement) =>
    readingOf(a) === readingOf(b);

/**
 * Whether one word in place of another is all that differs in the text of each
 * pair, as when a name is changed throughout.
 */
function isOneWordChanged(pairs: readonly [Statement, Statement][]): boolean {
    const changes = new Set<string>();
    for (const [from, to] of pairs) {
        const [a, b] = [from, to].map(
            ({ sourceText }) =>
                anyQuotes(sourceText).match(/[\w$]+|[^\w$\s]/g) ?? [],
        );
        if (a.length !== b.length) {
            return false;
        }
        for (const [i, word] of a.entries()) {
            if (word !== b[i]) {
                changes.add(`${word} ${b[i]}`);
            }
        }
    }
    return changes.size <= 1;
}

/**
 * What a statement declares or calls. Its id also counts the statements like
 * it above, which changes as they come and go.
 */
const keyOf = ({ id }: Statement) =>
    id.replace(/^broken:\d+$/, 'broken').replace(/#\d+$/, '');

/** Places known to be the same in two texts. */
export interface KnownPlace {
    before: number;
    after: number;
}

type Pairs = Map<Statement, Statement>;

/**
 * Which statement of `after` each statement of `before` is. One that holds a
 * known place is the one holding it in the other text. Of the rest that share
 * a key, those that read the same are paired when both texts hold as many of
 * them. What is left over was edited when it is in the same places in both: a
 * single statement in any way, several by one change of name. Any other has no
 * pair, since it could be one of several or none.
 *
 * With `isLost`, a statement that holds no known place has lost every place it
 * had and may be gone: it must read the same or have a name.
 */
function pairStatements(
    before: PatchText,
    after: PatchText,
    known: readonly KnownPlace[],
    isLost: boolean,
): Pairs {
    const pairs: Pairs = new Map();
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
    const free = Map.groupBy(
        after.statements.filter((statement) => !taken.has(statement)),
        keyOf,
    );
    const groups = Map.groupBy(
        before.statements.filter((statement) => !pairs.has(statement)),
        keyOf,
    );
    for (const [key, group] of groups) {
        const others = free.get(key) ?? [];
        const alike = Map.groupBy(others, readingOf);
        for (const [reading, same] of Map.groupBy(group, readingOf)) {
            const matches = alike.get(reading) ?? [];
            if (matches.length === same.length) {
                for (const [i, statement] of same.entries()) {
                    pairs.set(statement, matches[i]);
                    taken.add(matches[i]);
                }
            }
        }
        const rest = group.filter((statement) => !pairs.has(statement));
        const restOfOthers = others.filter((other) => !taken.has(other));
        const edited = rest.map((from, i): [Statement, Statement] => [
            from,
            restOfOthers[i],
        ]);
        if (
            rest.length === restOfOthers.length &&
            edited.every(
                ([from, to]) =>
                    group.indexOf(from) === others.indexOf(to) &&
                    (!isLost || from.name !== null),
            ) &&
            (edited.length === 1 || isOneWordChanged(edited))
        ) {
            for (const [from, to] of edited) {
                pairs.set(from, to);
            }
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

/** The carry between the statements of `before` and those in `pairs`. */
const carryOver =
    (before: PatchText, pairs: Pairs): Carry =>
    ({ end, start }) => {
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
                  isInSameText: isSameText(from, to),
                  start: newStart,
              };
    };

/** The pairs of the text each text was last compared with. */
const textPairs = new WeakMap<PatchText, { after: PatchText; pairs: Pairs }>();

/** The pairs two texts show by themselves. */
function pairsByText(before: PatchText, after: PatchText): Pairs {
    let found = textPairs.get(before);
    if (found?.after !== after) {
        found = { after, pairs: pairStatements(before, after, [], false) };
        textPairs.set(before, found);
    }
    return found.pairs;
}

/**
 * Carries spans of pattern text in `before` onto `after`. A span whose ends or
 * whose literal's quotes are gone has no place, nor has one in a statement
 * without a sure pair (`pairStatements`).
 */
export const carryByText = (before: PatchText, after: PatchText): Carry =>
    carryOver(before, pairsByText(before, after));

/**
 * The same for steps that lost their places after `before`, where `known` are
 * the places of the steps that kept theirs.
 */
export const carryLost = (
    before: PatchText,
    after: PatchText,
    known: readonly KnownPlace[],
): Carry => carryOver(before, pairStatements(before, after, known, true));

/**
 * The same through one edit, where `tracked` are places and where the editor
 * moved them. It moves by offset, so an edit that writes statements anew can
 * leave a place in another one. Where it is only settles which statement is
 * meant between copies, or tells a statement that took a new name from one
 * that is gone.
 */
export function carryTracked(
    before: PatchText,
    after: PatchText,
    tracked: readonly KnownPlace[],
): Carry {
    const byText = pairsByText(before, after);
    const hasKey = ({ statements }: PatchText, key: string) =>
        statements.some((statement) => keyOf(statement) === key);
    const known = tracked.filter((place) => {
        const from = before.statementAt(place.before);
        const to = after.statementAt(place.after);
        return (
            from &&
            to &&
            !byText.has(from) &&
            (isSameText(from, to) ||
                (!hasKey(after, keyOf(from)) &&
                    !hasKey(before, keyOf(to)) &&
                    isOneWordChanged([[from, to]])))
        );
    });
    return carryOver(
        before,
        known.length > 0 ? pairStatements(before, after, known, false) : byText,
    );
}

/**
 * Whether the texts differ only inside a line of one statement and `tracked`,
 * places and where the editor moved them, says so too, so that every place is
 * in the statement it was in. One label written over another may start a
 * different statement. An edit that writes more than the line anew can leave
 * the places on other lines where they were as the text moves.
 */
export function isEditWithinStatement(
    before: PatchText,
    after: PatchText,
    tracked: readonly KnownPlace[],
): boolean {
    const edit = diffEdit(before.text, after.text);
    if (!edit) {
        return false;
    }
    const removed = before.text.slice(edit.start, edit.end);
    if (
        /[\n;]/.test(removed + edit.text) ||
        (removed.includes(':') && edit.text.includes(':'))
    ) {
        return false;
    }
    const lineStart = before.text.lastIndexOf('\n', edit.start - 1) + 1;
    const lineEnd = before.text.indexOf('\n', edit.end);
    return tracked.every((place) => {
        const isBelow = lineEnd !== -1 && place.before > lineEnd;
        return (
            (place.before >= lineStart && !isBelow) ||
            place.after === place.before + (isBelow ? growth(edit) : 0)
        );
    });
}
