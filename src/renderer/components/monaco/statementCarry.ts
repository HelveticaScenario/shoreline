/** Carries places in the statements of one text of a patch onto another. */
import {
    buildPatchDocumentTree,
    canonicalFingerprint,
    diffEdit,
    diffEdits,
    growth,
    offsetAfter,
    oncePer,
    parseShoreline,
    type PatchSlotNode,
    slotKeyOf,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';

/** Where each step is in a text, or null for one that has no place there. */
export type Places = readonly (SourceSpan | null)[];

/** A patch as it reads at one moment, parsed when its statements are needed. */
export class PatchText {
    private parsed: readonly PatchSlotNode[] | null = null;

    constructor(readonly text: string) {}

    get statements(): readonly PatchSlotNode[] {
        this.parsed ??= buildPatchDocumentTree(parseShoreline(this.text)).slots;
        return this.parsed;
    }

    statementAt(offset: number): PatchSlotNode | undefined {
        return this.statements.find(
            ({ span }) => span.start <= offset && offset < span.end,
        );
    }
}

/** `text` with every quote the same. */
export const anyQuotes = (text: string) => text.replace(/["`]/g, "'");

/** What a statement says, however it is formatted. */
const readingOf = ({ node, sourceText }: PatchSlotNode): string =>
    (node && canonicalFingerprint(node)) ??
    anyQuotes(sourceText).replace(/\s+/g, ' ');

/** What a statement declares or does, whichever of its like it is. */
const keyOf = ({ id }: PatchSlotNode) => slotKeyOf(id);

/** The words and the other visible characters of a statement. */
const wordsOf = ({ sourceText }: PatchSlotNode) =>
    anyQuotes(sourceText).match(/[\p{L}\p{N}_$]+|\S/gu) ?? [];

const isSameText = (a: PatchSlotNode, b: PatchSlotNode) =>
    readingOf(a) === readingOf(b);

/**
 * Whether one word in place of another is all that differs in the text of each
 * pair, as when a name is changed throughout.
 */
function isOneWordChanged(
    pairs: readonly [PatchSlotNode, PatchSlotNode][],
): boolean {
    const changes = new Set<string>();
    for (const [from, to] of pairs) {
        const [a, b] = [from, to].map(wordsOf);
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

/** Where one place is in two texts. */
interface KnownPlace {
    before: number;
    after: number;
}

/** Where the steps that have a place in both texts are. */
const knownPlaces = (before: Places, after: Places): KnownPlace[] =>
    before.flatMap((place, i) => {
        const to = after[i];
        return place && to ? [{ after: to.start, before: place.start }] : [];
    });

type Pairs = Map<PatchSlotNode, PatchSlotNode>;

/**
 * Which statement of `after` each statement of `before` is. One that holds a
 * known place is the one holding it in the other text. Of the rest that share
 * a key, those that read the same are paired when both texts hold as many of
 * them. What is left over was edited when it is in the same places in both: a
 * single statement in any way, several by one change of name. Any other has no
 * pair, since it could be one of several or none.
 */
function pairStatements(
    before: PatchText,
    after: PatchText,
    known: readonly KnownPlace[],
): Pairs {
    const pairs: Pairs = new Map();
    const taken = new Set<PatchSlotNode>();
    for (const place of known) {
        const from = before.statementAt(place.before);
        const to = after.statementAt(place.after);
        if (from && to) {
            pairs.set(from, to);
            taken.add(to);
        }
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
        const edited = rest.map((from, i): [PatchSlotNode, PatchSlotNode] => [
            from,
            restOfOthers[i],
        ]);
        if (
            rest.length === restOfOthers.length &&
            edited.every(
                ([from, to]) => group.indexOf(from) === others.indexOf(to),
            ) &&
            (edited.length === 1 || isOneWordChanged(edited))
        ) {
            for (const [from, to] of edited) {
                pairs.set(from, to);
            }
        }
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

const editsBetween = oncePer((from: PatchSlotNode) =>
    oncePer((to: PatchSlotNode) =>
        diffEdits(anyQuotes(from.sourceText), anyQuotes(to.sourceText)),
    ),
);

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
        const edits = editsBetween(from)(to);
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

/** The pairs two texts show by themselves. */
const pairsByText = oncePer((before: PatchText) =>
    oncePer((after: PatchText) => pairStatements(before, after, [])),
);

/**
 * Carries spans of pattern text in `before` onto `after`. A span whose ends or
 * whose literal's quotes are gone has no place, nor has one in a statement
 * without a sure pair (`pairStatements`).
 */
export const carryByText = (before: PatchText, after: PatchText): Carry =>
    carryOver(before, pairsByText(before)(after));

/**
 * The same for steps that lost their places after `before`, given where every
 * step was in it and where each is in `after`, or was lost there.
 */
export const carryLost = (
    before: PatchText,
    after: PatchText,
    places: Places,
    spans: Places,
): Carry =>
    carryOver(
        before,
        pairStatements(before, after, knownPlaces(places, spans)),
    );

/**
 * Whether the statement at `place` in `after` was in `before` too, as another
 * than the one at `own`. Two that do not both parse may be pieces of one that
 * an edit split, so there it is another only if it reads the same.
 */
export function isAnotherStatement(
    before: PatchText,
    after: PatchText,
    own: SourceSpan,
    place: SourceSpan,
): boolean {
    const from = before.statementAt(own.start);
    const to = after.statementAt(place.start);
    return [...pairsByText(before)(after)].some(
        ([other, pair]) =>
            pair === to &&
            other !== from &&
            ((from?.node && other.node) || isSameText(other, pair)),
    );
}

const editBetween = oncePer((before: PatchText) =>
    oncePer((after: PatchText) => ({
        edit: diffEdit(before.text, after.text),
    })),
);

/**
 * Whether the text on one side of a place is as it was before `edit`. It may
 * not be, since places in text that is written anew keep their offsets.
 */
const isBeside = (edit: SourceEdit, { after, before }: KnownPlace): boolean =>
    (before <= edit.start && after === before) ||
    (before >= edit.end && after === before + growth(edit));

/**
 * Whether `edit` changes `text` only inside a line of one statement. One
 * label written over another may start a different statement.
 */
function isWithinStatement(text: string, edit: SourceEdit): boolean {
    const removed = text.slice(edit.start, edit.end);
    return !(
        /[\n;]/.test(removed + edit.text) ||
        (removed.includes(':') && edit.text.includes(':'))
    );
}

/**
 * The pairs of two texts between which the editor moved the places `tracked`.
 * Where it moved them tells which of several copies is meant, which of several
 * was edited, and a statement that took a new name from one that is gone.
 */
function pairsByEdit(
    before: PatchText,
    after: PatchText,
    tracked: readonly KnownPlace[],
): Pairs {
    const byText = pairsByText(before)(after);
    const taken = new Set(byText.values());
    const isAsMany = before.statements.length === after.statements.length;
    const hasKey = ({ statements }: PatchText, key: string) =>
        statements.some((statement) => keyOf(statement) === key);
    const known = tracked.filter((place) => {
        const from = before.statementAt(place.before);
        const to = after.statementAt(place.after);
        return (
            from &&
            to &&
            !byText.has(from) &&
            !taken.has(to) &&
            (isSameText(from, to) ||
                (isAsMany && from.id === to.id) ||
                (!hasKey(after, keyOf(from)) &&
                    !hasKey(before, keyOf(to)) &&
                    isOneWordChanged([[from, to]])))
        );
    });
    return known.length > 0 ? pairStatements(before, after, known) : byText;
}

/**
 * Where spans of `before` are in `after`, given where the editor `moved` them.
 * In a statement that reads the same, a span is where it was. In one that
 * reads differently, it is where the editor moved it, unless that is in
 * another statement. Text that does not parse has no statements to go by, so
 * there the editor is right only about a span beside the edit.
 */
export function carryTracked(
    before: PatchText,
    after: PatchText,
    spans: Places,
    moved: Places,
): Places {
    const { edit } = editBetween(before)(after);
    if (!edit) {
        return spans;
    }
    const tracked = knownPlaces(spans, moved);
    // An edit inside a statement leaves every span in the one it was in, so
    // none needs to be read.
    if (
        isWithinStatement(before.text, edit) &&
        tracked.every(
            (place) =>
                (edit.start < place.before && place.before < edit.end) ||
                isBeside(edit, place),
        )
    ) {
        return moved;
    }
    const pairs = pairsByEdit(before, after, tracked);
    const paired = new Set<PatchSlotNode | undefined>(pairs.values());
    const carry = carryOver(before, pairs);
    return spans.map((span, i) => {
        const range = moved[i];
        if (!span || !range) {
            return null;
        }
        const from = before.statementAt(span.start);
        const to = after.statementAt(range.start);
        const pair = from && pairs.get(from);
        const carried = pair && isSameText(from, pair) ? carry(span) : null;
        const isTracked =
            (pair && pair === to) ||
            (!(from?.node && to?.node) &&
                !paired.has(to) &&
                isBeside(edit, { after: range.start, before: span.start }));
        return carried ?? (isTracked ? range : null);
    });
}
