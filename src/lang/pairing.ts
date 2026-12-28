import type { ShorelineNode } from './ast';
import { canonicalEqual } from './facets/syntax';
import { lcsPairs } from './lcs';
import { oncePer } from './oncePer';
import type { PatchSlotNode } from './slots/types';

/** A statement or a call, by its code. */
interface Item {
    readonly sourceText: string;
    readonly node?: ShorelineNode | null;
}

/** A stretch of items in one text, and what is in its place in another. */
type Stretch<T> = readonly [from: readonly T[], to: readonly T[]];

/** Items are paired in order where comparing each with each takes longer. */
const MOST_COMPARISONS = 2_500;

const TOKENS = /[\w$.]+|[^\w$.\s'"`;]/g;

/** The code of an item without its layout: no space, quotes or last commas. */
const tokensOf = oncePer(({ sourceText }: Item): readonly string[] =>
    (sourceText.match(TOKENS) ?? []).filter(
        (token, i, all) => token !== ',' || !/^[)\]}]$/.test(all[i + 1] ?? ''),
    ),
);

/** Splits a stretch at the items that are a pair, each pair on its own. */
function split<T>(
    [from, to]: Stretch<T>,
    isPair: (a: T, b: T) => boolean,
): Stretch<T>[] {
    let i = 0;
    let j = 0;
    return [
        ...lcsPairs(from.length, to.length, (a, b) => isPair(from[a], to[b])),
        { ci: from.length, li: to.length },
    ].flatMap(({ ci, li }): Stretch<T>[] => {
        const before = [from.slice(i, ci), to.slice(j, li)] as const;
        i = ci + 1;
        j = li + 1;
        return [before, [from.slice(ci, i), to.slice(li, j)]];
    });
}

/** How much of the code of two items is the same, from 0 to 1. */
function likeness(a: readonly string[], b: readonly string[]): number {
    const left = Map.groupBy(b, (token) => token);
    const kept = a.filter((token) => left.get(token)?.pop() !== undefined);
    return (2 * kept.length) / Math.max(1, a.length + b.length);
}

/** Tells whether neither of two items is more like any other in the stretch. */
function mostAlike<T extends Item>([from, to]: Stretch<T>): (
    a: T,
    b: T,
) => boolean {
    const comparisons = from.length * to.length;
    if (comparisons === 1 || comparisons > MOST_COMPARISONS) {
        return () => true;
    }
    const alike = (a: T, b: T) => likeness(tokensOf(a), tokensOf(b));
    const most = new Map([
        ...from.map(
            (a) => [a, Math.max(...to.map((b) => alike(a, b)))] as const,
        ),
        ...to.map(
            (b) => [b, Math.max(...from.map((a) => alike(a, b)))] as const,
        ),
    ]);
    return (a, b) => alike(a, b) >= Math.max(most.get(a)!, most.get(b)!);
}

/** Pairs a stretch in order, by likeness where one text has more in it. */
function pairsIn<T extends Item>(stretch: Stretch<T>): (readonly [T, T])[] {
    const [from, to] = stretch;
    if (from.length === to.length) {
        return from.map((item, i) => [item, to[i]] as const);
    }
    return from.length > 0 && to.length > 0
        ? split(stretch, mostAlike(stretch)).flatMap(pairsIn)
        : [];
}

/**
 * Whether two statements or calls are the same code, whatever their layout. Two
 * performers can have what plays in another one, once someone formats it.
 */
export function isSameButLayout(a: Item, b: Item): boolean {
    if (a.sourceText === b.sourceText) {
        return true;
    }
    if (a.node && b.node) {
        return canonicalEqual(a.node, b.node);
    }
    const [one, other] = [tokensOf(a), tokensOf(b)];
    return (
        one.length === other.length && one.every((each, i) => each === other[i])
    );
}

/** What the repeats of a statement share of their slot IDs. */
export const slotKeyOf = (id: string): string => id.replace(/#\d+$/, '');

/** Names a statement for display by its slot ID: `bass`, `$setTempo`. */
export function slotLabelOf(id: string): string {
    const key = slotKeyOf(id);
    return key === 'stmt:top' ? 'statement' : key.slice(key.indexOf(':') + 1);
}

/**
 * Each statement of two texts, by the one it is in the other. Both have the
 * same key. The number of a repeat changes when another comes or goes, so
 * repeats are told apart by the statements around them, then by their code.
 */
export function pairSlots(
    from: readonly PatchSlotNode[],
    to: readonly PatchSlotNode[],
): ReadonlyMap<PatchSlotNode, PatchSlotNode> {
    const pairs = new Map<PatchSlotNode, PatchSlotNode>();
    // Where nothing repeats, an ID says which statement it is.
    if (![...from, ...to].some(({ id }) => slotKeyOf(id) !== id)) {
        const now = new Map(to.map((slot) => [slot.id, slot]));
        for (const a of from) {
            const b = now.get(a.id);
            if (b) {
                pairs.set(a, b).set(b, a);
            }
        }
        return pairs;
    }
    const byKey = (slots: readonly PatchSlotNode[]) =>
        Map.groupBy(slots, ({ id }) => slotKeyOf(id));
    // Those still in their place come first, then those that have moved, none
    // of them past one of its kind.
    for (const [olds, news] of [
        ...split([from, to], isSameButLayout),
        [from, to],
    ]) {
        const others = byKey(news);
        for (const [key, repeats] of byKey(olds)) {
            const found = split(
                [repeats, others.get(key) ?? []],
                (a, b) => pairs.get(a) === b,
            )
                .flatMap((stretch) => split(stretch, isSameButLayout))
                .flatMap(pairsIn);
            for (const [a, b] of found) {
                pairs.set(a, b).set(b, a);
            }
        }
    }
    return pairs;
}

/**
 * Tells which item of `from` one of `to` is, or undefined where it could be
 * another. An edited one is looked for between the items around it that are
 * the same: pairing from either end must give the same one, none there may be
 * gone, and neither may be more like another.
 */
export function surePairs<T extends Item>(
    from: readonly T[],
    to: readonly T[],
): (item: T) => T | undefined {
    const [ahead, back] = [
        [from, to] as const,
        [from.toReversed(), to.toReversed()] as const,
    ].map((all) => split(all, isSameButLayout));
    return (item) => {
        const [found, other] = [ahead, back].map((stretches) => {
            const stretch = stretches.find(([, now]) => now.includes(item));
            if (!stretch || stretch[0].length > stretch[1].length) {
                return undefined;
            }
            const pair = pairsIn(stretch).find(([, now]) => now === item);
            return pair && mostAlike(stretch)(...pair) ? pair[0] : undefined;
        });
        return found === other ? found : undefined;
    };
}

/** The item of `from` that `item` of `to` is. */
export const surePairOf = <T extends Item>(
    from: readonly T[],
    to: readonly T[],
    item: T,
): T | undefined => surePairs(from, to)(item);
