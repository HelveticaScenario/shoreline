import type { SourceSpan } from '../ast';
import { codePieces } from '../codePieces';
import { misfitsIn } from '../misfits';
import { parseShoreline } from '../parser';
import type { SourceEdit } from '../textEdit';
import { listParts, spanOf } from './listParts';
import { unitsOf } from './strays';
import {
    isBack,
    isNew,
    type UndoneChar,
    versionOf,
    wordsIn,
} from './undoneText';

/** A text of characters, and of what edits write, which is none of them. */
export interface Written {
    readonly text: string;
    readonly at: readonly (number | null)[];
}

/** A version of a text once `edits`, none over another, are made in it. */
export function written(
    { at, text }: Written,
    edits: readonly SourceEdit[],
): Written {
    const places = [...at];
    let left = text;
    const ordered = edits.toSorted((a, b) => a.start - b.start);
    for (const { end, start, text: added } of ordered.toReversed()) {
        places.splice(start, end - start, ...Array.from(added, () => null));
        left = left.slice(0, start) + added + left.slice(end);
    }
    return { at: places, text: left };
}

/** The places of a span of a text that are of its characters. */
const placesOf = ({ at }: Written, { end, start }: SourceSpan) =>
    at.slice(start, end).filter((i) => i !== null);

/** Each word, but for one that edits wrote all of. */
const wordsOf = ({ at, text }: Written): Written[] =>
    wordsIn(text)
        .map(({ end, start }) => ({
            at: at.slice(start, end),
            text: text.slice(start, end),
        }))
        .filter((word) => word.at.some((i) => i !== null));

/** Whether there was a time that had all of some code, with nothing ever in it. */
function wasThere(
    chars: readonly UndoneChar[],
    places: readonly (number | null)[],
): boolean {
    const code = places.filter((i) => i !== null);
    const all = code.map((i) => chars[i]);
    const last = Math.max(
        ...all.map(({ was, writtenAt = was ? -1 : Infinity }) => writtenAt),
    );
    return (
        code.at(-1)! - code[0] === places.length - 1 &&
        all.every(({ takenAt = Infinity }) => last < takenAt)
    );
}

/** The places of the characters of each track's name. */
const namesOf = (version: Written) =>
    parseShoreline(version.text).program.body.flatMap((statement) =>
        statement.type === 'TrackStatement'
            ? placesOf(version, statement.label)
            : [],
    );

/** Some code, by the places of its first and its last character. */
type Stretch = readonly [first: number, last: number];

interface Fault {
    readonly kind: string;
    /** The place of its first character. */
    readonly first: number;
    /** Where the code is that is wrong. */
    readonly at: readonly number[];
}

/** What cannot play in a text. */
function faultsOf({ at, text }: Written): Fault[] {
    const parsed = parseShoreline(text);
    const first = at.find((i) => i !== null) ?? 0;
    const placeOf = (offset: number) =>
        at.slice(0, offset + 1).findLast((i) => i !== null) ?? first;
    return [
        ...parsed.broken.map(({ diagnostic, start }) => {
            const before = text.slice(0, diagnostic.start).trimEnd().length;
            return {
                at: [before - 1, diagnostic.start],
                kind: 'broken',
                start,
            };
        }),
        ...misfitsIn(parsed).map(({ kind, span: { start } }) => ({
            at: [start],
            kind,
            start,
        })),
    ].map(({ at: offsets, kind, start }) => ({
        at: offsets.map(placeOf),
        first: placeOf(start),
        kind,
    }));
}

function stretchesOf(version: Written, spans: readonly SourceSpan[]) {
    return spans.flatMap((span): Stretch[] => {
        const places = placesOf(version, span);
        return places.length > 0 ? [[places[0], places.at(-1)!]] : [];
    });
}

/** The least stretches that have each of some, of which none has part. */
function joined(stretches: readonly Stretch[]): Stretch[] {
    const all: Stretch[] = [];
    for (const [first, last] of stretches.toSorted(([a], [b]) => a - b)) {
        const before = all.at(-1);
        if (before && first <= before[1]) {
            all[all.length - 1] = [before[0], Math.max(before[1], last)];
        } else {
            all.push([first, last]);
        }
    }
    return all;
}

/** The `//` comments of a text, with the lines of one right after another together. */
function commentsIn(text: string): SourceSpan[][] {
    const all: SourceSpan[][] = [];
    const isLine = (at: number) =>
        text.slice(text.lastIndexOf('\n', at - 1) + 1, at).trim() === '';
    for (const comment of codePieces(text).comments) {
        const last = all.at(-1)?.at(-1);
        if (text[comment.start + 1] !== '/') {
            continue;
        }
        if (
            last &&
            isLine(last.start) &&
            text.slice(last.end, comment.start).trim() === ''
        ) {
            all.at(-1)!.push(comment);
        } else {
            all.push([comment]);
        }
    }
    return all;
}

/** The marks that a line of a comment starts with. */
const MARKS = /^\/\/(?:[ \t]*\/\/)*/;

/** Texts with the code in their comments, but for the notes of the first. */
function uncommented(
    chars: readonly UndoneChar[],
    texts: readonly Written[],
): Written[] {
    const [{ at, text: left }] = texts;
    // Lines can be one piece of code, so where one has changed, none is a note.
    const notes = commentsIn(left)
        .filter((lines) =>
            lines.every(({ end, start }) =>
                wasThere(chars, at.slice(start, end)),
            ),
        )
        .flat();
    const kept = new Set(notes.map(({ start }) => at[start]));
    return texts.map((each) =>
        written(
            each,
            commentsIn(each.text)
                .flat()
                .filter(({ start }) => !kept.has(each.at[start]))
                .map(({ start }) => {
                    const [marks] = MARKS.exec(each.text.slice(start))!;
                    return { end: start + marks.length, start, text: '' };
                }),
        ),
    );
}

/** The texts, and what they are without comment marks, those of a line less each time. */
function uncommentedAll(
    chars: readonly UndoneChar[],
    texts: readonly Written[],
): Written[][] {
    const all: Written[][] = [];
    let next = [...texts];
    while (next.some(({ text }, i) => text !== all.at(-1)?.[i].text)) {
        all.push(next);
        next = uncommented(chars, next);
    }
    return all;
}

/** Where the statements of some texts are, each with the mark that it is one line of a comment. */
function statementsOf(
    chars: readonly UndoneChar[],
    texts: readonly Written[],
): Stretch[] {
    const stretches = texts.flatMap((each) => {
        const { parts, pieces } = listParts(each.text);
        return stretchesOf(
            each,
            parts.map((part) => spanOf(pieces, part)),
        );
    });
    return joined(stretches).map(([first, last]) => {
        let start = first;
        while (/[/ \t]/.test(chars[start - 1]?.text ?? '')) {
            start--;
        }
        return [start, last];
    });
}

const isIn =
    (place: number) =>
    ([first, last]: Stretch): boolean =>
        first <= place && place <= last;

/** Whether others wrote since in a stretch of a text, and right beside what comes back. */
function theirsIn(
    chars: readonly UndoneChar[],
    { at, text }: Written,
    stretch: Stretch,
): { readonly isAny: boolean; readonly isBeside: boolean } {
    const kinds = at.flatMap((i, k) => {
        if (i === null || !isIn(i)(stretch) || /[ \t]/.test(text[k])) {
            return [];
        }
        return [isNew(chars[i]) ? 'new' : isBack(chars[i]) ? 'back' : ' '];
    });
    return {
        isAny: kinds.includes('new'),
        isBeside: /newback|backnew/.test(kinds.join('')),
    };
}

/**
 * Where undoing a step would spoil code, by the stretches of code around each
 * such place, the least first and all of the statement last: where `left` has a
 * word that nobody wrote, or code that cannot play. Code that cannot play in the
 * text there is may stay so. Code that could not before the step may be so again
 * if others wrote nothing in its statement since, or wrote it elsewhere in one
 * that cannot play as it is.
 */
function spoiledIn(chars: readonly UndoneChar[], left: Written): Stretch[][] {
    const live = versionOf(chars, ({ is }) => is);
    const before = versionOf(chars, ({ was }) => was);
    if (left.text === live.text || left.text === before.text) {
        return [];
    }
    const versions = uncommentedAll(chars, [left, live, before]);
    const statements = statementsOf(chars, versions.flat());
    const faults = versions.flatMap(([own], k) => {
        const found = faultsOf(own);
        const theirs = found.length === 0 ? [] : versions.slice(0, k + 1);
        const [now, prior] = [1, 2].map((which) =>
            theirs.flatMap((each) => faultsOf(each[which])),
        );
        return found.filter(({ first, kind }) => {
            const isSame = (each: Fault) =>
                each.first === first && each.kind === kind;
            const statement = statements.find(isIn(first)) ?? [first, first];
            const { isAny, isBeside } = theirsIn(chars, left, statement);
            const isPlaying = !now.some((each) => isIn(each.first)(statement));
            const isTheirs = isBeside || (isAny && isPlaying);
            return !now.some(isSame) && (isTheirs || !prior.some(isSame));
        });
    });
    /** A word with each of its characters, as an edit can write some anew. */
    const keysOf = ({ at, text }: Written) =>
        at.filter((i) => i !== null).map((i) => `${i} ${text}`);
    const known = new Set([live, before].flatMap(wordsOf).flatMap(keysOf));
    /** Whether a word was there at some time. */
    const isKnown = (word: Written) =>
        keysOf(word).some((key) => known.has(key)) || wasThere(chars, word.at);
    const names = new Set(namesOf(left));
    /** Whether a word is a track's name that the step only took a part out of. */
    const isName = ({ at }: Written) =>
        at.every((i) => i !== null && names.has(i) && chars[i].is) &&
        chars
            .slice(at[0]!, at.at(-1)!)
            .every(({ is, text }) => !is || /[\w$]/.test(text));
    const unknown = wordsOf(left).filter(
        (word) => !isKnown(word) && !isName(word),
    );
    const units = versions
        .flat()
        .flatMap((each) => stretchesOf(each, unitsOf(each.text)))
        .sort(([a, b], [c, d]) => b - a - (d - c));
    return [
        ...faults.map(({ at }) => at),
        ...unknown.map(({ at }) => [at.find((i) => i !== null)!]),
    ].map((places) => {
        const isAround = (stretch: Stretch) =>
            places.some((place) => isIn(place)(stretch));
        return [...units.filter(isAround), ...statements.filter(isAround)];
    });
}

/** The places of what a step did, by what has nothing left in between. */
function changesOf(chars: readonly UndoneChar[]): number[][] {
    const changes: number[][] = [];
    let isOpen = false;
    chars.forEach(({ is, isTaken, stays }, i) => {
        if (isTaken || is !== stays) {
            if (!isOpen) {
                changes.push([]);
            }
            changes.at(-1)!.push(i);
            isOpen = true;
        } else if (is) {
            isOpen = false;
        }
    });
    return changes;
}

/**
 * What of a step waits, by its places, as undoing it would spoil code: what the
 * step did in the least of the code around that where it did anything, whole.
 * Lines that are commented out wait with all of their statement.
 */
export function waitsIn(
    chars: readonly UndoneChar[],
    left: Written,
): ReadonlySet<number> {
    const changes = changesOf(chars);
    const waits = spoiledIn(chars, left).flatMap((around) => {
        const own = changes.map((change) =>
            change.filter((i) => around.some(isIn(i))),
        );
        const least = around
            .map((stretch) =>
                own.filter((change) => change.some((i) => isIn(i)(stretch))),
            )
            .find(({ length }) => length > 0);
        const isComment = least?.some((change) =>
            change
                .map((i) => chars[i].text)
                .join('')
                .includes('//'),
        );
        return (isComment ? own : (least ?? [])).flat();
    });
    return new Set(waits);
}
