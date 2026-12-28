import { entriesByName, type optionsAround } from '@shoreline/lang';
import type { Change } from './changes';
import { readPatch } from './patches';
import { isSound, readersOf, textFor, type Tile } from './reorder';
import { areOptions, isWhole, scan } from './scans';

export type Options = ReturnType<typeof optionsAround>[number];

/** The options of a call in a text, by default where they are in what plays. */
export type OptionsIn = (source: string, at?: number) => Options | undefined;

/** Code of the options of a call, such as an entry or a comment. */
export interface Stretch {
    readonly from: number;
    readonly to: number;
}

/** What is between the braces of a call's options, and each stretch in it. */
export interface Inside extends Stretch {
    readonly optionsIn: OptionsIn;
    readonly source: string;
    readonly stretches: readonly Stretch[];
}

/** The options of a call in a text, if it has them. */
export function insideOf(source: string, optionsIn: OptionsIn): Inside | null {
    const options = optionsIn(source);
    if (!options) {
        return null;
    }
    const [from, to] = [options.start + 1, options.end - 1];
    const entries = [...entriesByName(options).values()].map(
        ({ end, start }) => ({ from: start, to: end }),
    );
    const comments = readPatch(source)
        .tree.parsed.comments.map(({ end, start }) => ({
            from: start,
            to: end,
        }))
        .filter(
            (each) =>
                from <= each.from &&
                each.to <= to &&
                !entries.some(
                    (entry) => entry.from < each.to && each.from < entry.to,
                ),
        );
    const stretches = [...entries, ...comments].sort((a, b) => a.from - b.from);
    return { from, optionsIn, source, stretches, to };
}

interface Cut {
    readonly left: readonly Change[];
    readonly right: readonly Change[];
    readonly tiles: readonly Tile[];
}

/**
 * The options cut where neither a stretch nor a change is, with `cs` made to
 * them, so that each tile is options or no code whoever's changes are made. Null
 * if one of `cs` is to more than the options.
 */
export function tilesOf(inside: Inside, cs: readonly Change[]): Cut | null {
    const { from: a, source, stretches, to: b } = inside;
    const left = cs.filter(({ from, to }) => to <= a && from < a);
    const right = cs.filter(({ from, to }) => from >= b && to > b);
    const mid = cs.slice(left.length, cs.length - right.length);
    if (mid.some(({ from, to }) => from < a || b < to)) {
        return null;
    }
    const isCut = (at: number) =>
        ![...stretches, ...mid].some(({ from, to }) => from < at && at < to);
    const cuts = [
        ...new Set([
            a,
            b,
            ...[...stretches, ...mid].flatMap(({ from, to }) => [from, to]),
        ]),
    ]
        .filter(isCut)
        .sort((x, y) => x - y);
    const tiles: Tile[] = [];
    let k = 0;
    for (const [i, from] of cuts.entries()) {
        for (; k < mid.length && mid[k].to === from; k++) {
            tiles.push({ cs: [mid[k]], from, to: from });
        }
        const to = cuts.at(i + 1);
        if (to !== undefined) {
            const start = k;
            while (k < mid.length && mid[k].from < to) {
                k++;
            }
            tiles.push({ cs: mid.slice(start, k), from, to });
        }
    }
    const joined = joinedIn(source, tiles);
    return joined && { left, right, tiles: joined };
}

/** With more people's changes in an option, a check of it would take too long. */
const MOST_OWNERS = 8;

/**
 * `tiles`, with those joined that are no options apart, to anyone. Null where too
 * many hold changes in one.
 */
function joinedIn(
    source: string,
    tiles: readonly Tile[],
): readonly Tile[] | null {
    let now = tiles;
    for (;;) {
        const isCrowded = now.some(
            ({ cs }) =>
                new Set(cs.map(({ owner }) => owner)).size > MOST_OWNERS,
        );
        if (isCrowded) {
            return null;
        }
        const i = now.findIndex((tile) => !isSound(source, tile));
        if (i < 0) {
            return now;
        }
        const next = joinedAt(source, now, i);
        if (!next) {
            return null;
        }
        now = next;
    }
}

function joinedAt(
    source: string,
    tiles: readonly Tile[],
    i: number,
): readonly Tile[] | null {
    const join = (from: number, to: number) =>
        tiles.toSpliced(from, to - from + 1, {
            cs: tiles.slice(from, to + 1).flatMap(({ cs }) => cs),
            from: tiles[from].from,
            to: tiles[to].to,
        });
    const readers = readersOf(tiles[i].cs);
    const texts = readers.map((who) => textFor(source, tiles[i], who));
    const after = tiles.at(i + 1);
    if (!texts.every(isWhole)) {
        // A comment to the end of its line takes the break that ends it.
        const gap =
            after?.cs.length === 0 &&
            texts.every(
                (text) => isWhole(text) || scan(text).mode === 'line',
            ) &&
            /^[ \t]*\r?\n/.exec(source.slice(after.from, after.to));
        if (after && gap && after.from + gap[0].length < after.to) {
            const at = after.from + gap[0].length;
            return tiles.toSpliced(
                i,
                2,
                { ...tiles[i], to: at },
                { ...after, from: at },
            );
        }
        return after ? join(i, i + 1) : null;
    }
    // Code that is no option goes on from what is before it, or into the next.
    const k = texts.findIndex((text) => !areOptions(text));
    let needs = scan(texts[k]).lead === 0;
    for (let prior = i - 1; needs && prior >= 0; prior--) {
        const { head, lead, trail } = scan(
            textFor(source, tiles[prior], readers[k]),
        );
        if (head !== 'nothing' && trail === 0) {
            return join(prior, i);
        }
        needs = lead + trail === 0;
    }
    return after ? join(i, i + 1) : i > 0 ? join(i - 1, i) : null;
}
