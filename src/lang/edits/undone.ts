import type { SourceSpan } from '../ast';
import { codePieces } from '../codePieces';
import { applyEdits, type SourceEdit } from '../textEdit';
import { dropBreaks } from './backLines';
import { bracesFor } from './braces';
import { madeWithOlder } from './inPlace';
import { remade, type Retold, retold } from './retold';
import { GAP, joinedAtSeams, type Pieced } from './seams';
import { waitsIn, written } from './spoiled';
import { dropStrays, goesOn, goesOnFrom } from './strays';
import { theirsIn } from './theirs';
import {
    isBack,
    isNew,
    type UndoneChar,
    type Version,
    versionOf,
    wordsIn,
} from './undoneText';

export type { UndoneChar };

export interface Undone {
    /** Which of the characters are there once it is undone. */
    readonly stays: readonly boolean[];
    readonly text: string;
    /** The edits to make to that text, one lot after the other, each in order. */
    readonly edits: readonly (readonly SourceEdit[])[];
    /** What the step has yet to take out or put back, as that would spoil code. */
    readonly waits: ReadonlySet<number>;
}

/**
 * What undoing a step leaves where others have changed the text since: `all`
 * are in order, with those that are gone where they were. Code that others wrote
 * in is theirs and stays, and what they took out or wrote over stays gone. Where
 * they changed what is beside the code that goes or comes back, it has the
 * commas and the braces that it needs, and all else is just what it was. A
 * statement that this would spoil waits, as it is.
 */
export function undone(all: readonly UndoneChar[]): Undone {
    const left = undoneAs(retold(all), all);
    if (all.every(({ is }, i) => is === left.stays[i])) {
        return left;
    }
    const next = versionOf(all, (_, i) => left.stays[i]);
    const { chars, from } = remade(all);
    // What others wrote again stays, so none of it is left to wait.
    const isLeft = (i: number) => all[i].isTaken || all[i].is !== all[i].stays;
    const waits = new Set([
        ...madeWithOlder(chars)
            .map((i) => from[i])
            .filter(isLeft),
        ...waitsIn(all, left.edits.reduce(written, next)),
    ]);
    if (waits.size === 0) {
        return left;
    }
    const rest = undone(
        all.map((char, i) =>
            waits.has(i) ? { ...char, isTaken: false, stays: char.is } : char,
        ),
    );
    return { ...rest, waits: waits.union(rest.waits) };
}

/** What undoing a step leaves, by all of the characters that it was told of. */
function undoneAs(
    { at, chars, moves }: Retold,
    all: readonly UndoneChar[],
): Undone {
    const left = undoneIn(chars);
    const stays = all.map(() => false);
    at.forEach((from, i) => {
        if (from !== null) {
            stays[from] = left.stays[i];
        }
    });
    const textOf = (from: number, to: number) =>
        versionOf(all.slice(from, to), (_, i) => stays[from + i]).text;
    /** Where each character is in the text, and where the text ends. */
    const starts = [0];
    all.forEach(({ text }, i) =>
        starts.push(starts[i] + (stays[i] ? text.length : 0)),
    );
    const moving = moves.flatMap(({ first, last, to }) => {
        const [start, next] = [starts[first], starts[to]];
        const text = textOf(first, last + 1);
        return text === ''
            ? []
            : [
                  { end: start + text.length, start, text: '' },
                  { end: next, start: next, text },
              ];
    });
    const breaks = at.flatMap((from, i) => {
        if (from !== null || !left.stays[i]) {
            return [];
        }
        const next = at.slice(i).find((each) => each !== null) ?? all.length;
        const start = starts[next];
        return [{ end: start, start, text: chars[i].text }];
    });
    const first = [...moving, ...breaks].sort((a, b) => a.start - b.start);
    return {
        edits: [first, ...left.edits],
        stays,
        text: textOf(0, all.length),
        waits: new Set(),
    };
}

function undoneIn(chars: readonly UndoneChar[]): Omit<Undone, 'waits'> {
    const stays = chars.map((char) => char.stays);
    const isLost = ({ is, stays: isLeft, was }: UndoneChar) =>
        was && !is && !isLeft;
    if (!chars.some((c) => isNew(c) || isLost(c) || c.isTaken)) {
        const { text } = versionOf(chars, ({ stays: isLeft }) => isLeft);
        return { edits: [], stays, text };
    }
    const now = judged(chars);
    const before = versionOf(chars, ({ was }) => was);
    keepTheirs(chars, now, stays);
    dropStrays(chars, before, stays);
    dropBreaks(chars, stays);
    const live = versionOf(chars, ({ is }) => is);
    const others = [live, before, takenOut(chars)];
    const joinedOf = (version: Version) =>
        joinedAtSeams(piecedOf(chars, version, others));
    const first = versionOf(chars, (_, i) => stays[i]);
    keepCommas(chars, first, joinedOf(first), stays);
    const next = versionOf(chars, (_, i) => stays[i]);
    if (chars.every(({ is }, i) => is === stays[i])) {
        return { edits: [], stays, text: next.text };
    }
    const joined = applyEdits(next.text, joinedOf(next));
    const braced = bracesFor(joined, chars, next, before);
    return { edits: [joined.edits, braced], stays, text: next.text };
}

/**
 * The text to find in what others made theirs: what is there, and what is gone
 * that keeps it apart. A comma does so in a list, but makes one statement of
 * two, so that of a line which is gone whole is not in it.
 */
function judged(chars: readonly UndoneChar[]): Version {
    const beside = besideTheirs(chars);
    const isJudged = (char: UndoneChar, i: number) =>
        char.is || isNew(char) || beside.has(i);
    const all = versionOf(chars, isJudged);
    const isEnd = (i: number) => (chars[i]?.text ?? '\n') === '\n';
    const isOfGoneLine = (i: number) => {
        let [first, last] = [i, i];
        while (!isEnd(first - 1)) {
            first--;
        }
        while (!isEnd(last + 1)) {
            last++;
        }
        return !chars
            .slice(first, last + 1)
            .some((char) => char.is || isNew(char));
    };
    const joining = new Set(
        codePieces(all.text)
            .pieces.filter(({ list, text }) => text === ',' && list === '')
            .map(({ start }) => all.at[start])
            .filter(isOfGoneLine),
    );
    return versionOf(chars, (char, i) => isJudged(char, i) && !joining.has(i));
}

/**
 * What is gone beside code of others that comes back, and keeps that apart, and
 * every comma that is gone.
 */
function besideTheirs(chars: readonly UndoneChar[]): ReadonlySet<number> {
    const beside = new Set<number>();
    let last: UndoneChar | undefined;
    let gone: number[] = [];
    chars.forEach((char, i) => {
        if (char.is || isNew(char)) {
            const isBeside = !char.is || last?.is === false;
            gone.filter((at) => isBeside || chars[at].text === ',').forEach(
                (at) => beside.add(at),
            );
            last = char;
            gone = [];
        } else if (isBack(char) || char.text === ',') {
            gone.push(i);
        }
    });
    return beside;
}

/** Has what others made theirs stay, and nothing come back in place of it. */
function keepTheirs(
    chars: readonly UndoneChar[],
    now: Version,
    stays: boolean[],
): void {
    /** What comes back in a span, or right beside it with nothing between. */
    const backIn = ({ end, start }: SourceSpan): number[] => {
        const from = (now.at[start - 1] ?? -1) + 1;
        const to = now.at[end] ?? chars.length;
        const [first, last] = [now.at[start], now.at[end - 1]];
        const inside = (a: number, b: number) =>
            chars
                .slice(a, b)
                .flatMap((char, i) => (isBack(char) ? [a + i] : []));
        const textOf = (at: readonly number[]) =>
            at.map((i) => chars[i].text).join('');
        const [left, right] = [inside(from, first), inside(last, to)];
        return [
            ...(goesOn(textOf(left)) ? left : []),
            ...inside(first, last),
            ...(goesOnFrom(textOf(right)) ? right : []),
        ];
    };
    const { braces, over, whole } = theirsIn(now.text, {
        goes: (at) => !chars[now.at[at]].stays,
        isNew: (at) => isNew(chars[now.at[at]]),
        isReplaced: (span) => backIn(span).length > 0,
        isThere: (at) => chars[now.at[at]].is,
    });
    const isThere = ({ end, start }: SourceSpan) =>
        now.at.slice(start, end).some((i) => chars[i].is);
    whole
        .filter(isThere)
        .flatMap(backIn)
        .forEach((i) => (stays[i] = false));
    const keep = ({ end, start }: SourceSpan) =>
        now.at
            .slice(start, end)
            .forEach((i) => (stays[i] ||= chars[i].is || isNew(chars[i])));
    const kept = [...whole, ...braces];
    kept.forEach(keep);
    const words = wordsIn(now.text).filter(({ end, start }) =>
        now.at.slice(start, end).every((i) => isNew(chars[i])),
    );
    spacesBeside(
        now.text,
        [...kept, ...words],
        (at) => stays[now.at[at]],
    ).forEach(keep);
    over.forEach(({ end, start }) => {
        now.at.slice(start, end).forEach((i) => (stays[i] = chars[i].stays));
    });
}

/** Has a comma stay, or come back, where `edits` would write one instead. */
function keepCommas(
    chars: readonly UndoneChar[],
    { at }: Version,
    edits: readonly SourceEdit[],
    stays: boolean[],
): void {
    for (const { end, start, text } of edits) {
        const [from, to] = [at[start - 1], at[end]];
        let last = from;
        for (const part of start === end ? text : '') {
            const next = chars.findIndex(
                (char, i) =>
                    last < i &&
                    i < to &&
                    char.text === part &&
                    (char.is || char.stays),
            );
            if (next === -1) {
                break;
            }
            stays[next] = true;
            last = next;
        }
    }
}

/** The space beside what is kept, where no other is left there. */
function spacesBeside(
    source: string,
    kept: readonly SourceSpan[],
    isLeft: (at: number) => boolean,
): SourceSpan[] {
    /** Whether the code that is left next to `at`, `step` by `step`, is right there. */
    const isTight = (at: number, step: 1 | -1) => {
        let next = at;
        while (next >= 0 && next < source.length && !isLeft(next)) {
            next += step;
        }
        // So is the end of the text, for the line that is before it.
        return (
            next === source.length || /[^\s()[\],;'"`]/.test(source[next] ?? '')
        );
    };
    return kept.flatMap(({ end, start }) => {
        let [before, after] = [0, 0];
        while (/\s/.test(source.charAt(start - before - 1))) {
            before++;
        }
        while (/\s/.test(source.charAt(end + after))) {
            after++;
        }
        return [
            ...(isTight(start - 1, -1)
                ? [{ end: start, start: start - before }]
                : []),
            ...(isTight(end, 1) ? [{ end: end + after, start: end }] : []),
        ];
    });
}

/**
 * All that the step took out, with a mark between what was not together, and the
 * commas that were between it.
 */
function takenOut(chars: readonly UndoneChar[]): Version {
    const at: number[] = [];
    let text = '';
    let between = '';
    chars.forEach((char, i) => {
        if (char.stays && !char.is) {
            at.push(...Array.from(between, () => chars.length), i);
            text += between + char.text;
            between = '';
        } else if (char.text === ',') {
            between += between.endsWith(',') ? '' : ',';
        } else if (char.is || char.was) {
            between += between.endsWith(GAP) ? '' : GAP;
        }
    });
    return { at, text };
}

/** Text `next`, put together from what is in `others`. */
function piecedOf(
    chars: readonly UndoneChar[],
    next: Version,
    others: readonly Version[],
): Pieced {
    /** Also a mark between two pieces, which is past the characters. */
    const isCode = (i: number) => /\S/.test(chars[i]?.text ?? GAP);
    const places = others.map(({ at }) => new Map(at.map((i, k) => [i, k])));
    /** The code before each character, in each of the others. */
    const priors = others.map(({ at }) => {
        let last = -1;
        return new Map(
            at.filter(isCode).map((i) => {
                const prior = last;
                last = i;
                return [i, prior];
            }),
        );
    });
    const stretches = next.at.map((i, at) => ({
        end: at + 1,
        from: places.map((place) => place.get(i) ?? null),
        start: at,
    }));
    const seams: number[] = [];
    const ends: number[] = [];
    let last = -1;
    next.at.forEach((i, at) => {
        if (!isCode(i)) {
            return;
        }
        const between = chars.slice(last + 1, i);
        // Others wrote what has nothing between it as it is.
        const isWritten =
            between.length === 0 &&
            [last, i].every((k) => chars[k] && isNew(chars[k]));
        if (!isWritten && !priors.some((prior) => prior.get(i) === last)) {
            seams.push(at);
        }
        if (between.some(({ text }) => text === '\n')) {
            ends.push(at);
        }
        last = i;
    });
    return {
        ends,
        leads: [],
        movesMethods: true,
        seams,
        source: next.text,
        stretches,
        texts: others.map(({ text }) => text),
    };
}
