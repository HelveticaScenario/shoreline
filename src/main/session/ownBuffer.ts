import {
    applyEdits,
    type PatchDocumentTree,
    type PatchSlotNode,
} from '@shoreline/lang';
import { patchRefusal } from '../dsl/patchRefusal';
import { isSlotBroken, parseTree } from './hostSlotTree';
import type { ViewChar } from './peerEditHistory';

/** Offsets outside every slot. */
const NO_SLOT = -1;

/** A buffer put together from live and rewound slots. */
interface Composed {
    text: string;
    /** The live slot each character of `text` sits in or beside. */
    slotOf: number[];
    /** Whether each character of `text` is in the live buffer. */
    isLive: boolean[];
}

/**
 * The playing buffer as one performer left it. Each slot that does not parse
 * is taken from `view()`, the buffer without the edits others made since it
 * last parsed, so no one else's broken code reaches the run; every other slot
 * keeps its live text, whose facets the claims divide between performers.
 * Where the two together do not parse, a break has split or joined statements,
 * and the slots it touches come from the view as well. A syntax error left
 * after that is the performer's own and throws the refusal that names it.
 */
export function ownBuffer(
    source: string,
    liveTree: PatchDocumentTree,
    view: () => readonly ViewChar[] | null,
): { source: string; tree: PatchDocumentTree } {
    const { slots } = liveTree;
    const brokenLive = slots.filter(isSlotBroken);
    if (brokenLive.length === 0) {
        return { source, tree: liveTree };
    }
    const chars = view();
    if (!chars) {
        throw syntaxRefusal(source, brokenLive);
    }
    const parts = matchSlots(source, slots, chars);
    const rewound = new Set(
        slots.flatMap((slot, i) => (isSlotBroken(slot) ? [i] : [])),
    );
    let isStrict = false;
    while (true) {
        const composed = compose(chars, parts, rewound, isStrict);
        const tree = parseTree(composed.text);
        const stillBroken = tree.slots.filter(isSlotBroken);
        if (stillBroken.length === 0) {
            return withoutDeleted(composed, tree, liveTree);
        }
        const touched = new Set(
            stillBroken.flatMap(({ span }) =>
                composed.slotOf.slice(span.start, span.end),
            ),
        );
        touched.delete(NO_SLOT);
        const known = rewound.size;
        for (const i of touched) {
            rewound.add(i);
        }
        if (rewound.size > known) {
            continue;
        }
        if (isStrict) {
            const named = [...touched]
                .map((i) => slots[i])
                .filter(isSlotBroken);
            throw syntaxRefusal(source, named.length > 0 ? named : brokenLive);
        }
        isStrict = true;
    }
}

/** Leaves out the statements the view brings back that others deleted. */
function withoutDeleted(
    { isLive, text }: Composed,
    tree: PatchDocumentTree,
    liveTree: PatchDocumentTree,
): { source: string; tree: PatchDocumentTree } {
    const deleted = tree.slots.filter(({ id, span }) => {
        const live = liveTree.byId.get(id);
        return (
            !(live && isSlotBroken(live)) &&
            !isLive.slice(span.start, span.end).includes(true)
        );
    });
    if (deleted.length === 0) {
        return { source: text, tree };
    }
    const kept = applyEdits(
        text,
        deleted.map(({ span }) => ({ ...span, text: '' })),
    ).text;
    return { source: kept, tree: parseTree(kept) };
}

/** Which live slots the characters of the buffer belong to. */
interface SlotMatches {
    /** The slot at each live offset. */
    liveAt: readonly number[];
    /**
     * The live slots that hold what is left of the statement each character
     * was in when the buffer last parsed, or null for one in no statement.
     */
    heirs: readonly (ReadonlySet<number> | null)[];
}

function matchSlots(
    source: string,
    slots: readonly PatchSlotNode[],
    chars: readonly ViewChar[],
): SlotMatches {
    const liveAt = slotOffsets(source, slots);
    const base = chars
        .filter((c) => c.base)
        .map((c) => c.text)
        .join('');
    const baseSlots = parseTree(base).slots;
    const baseAt = slotOffsets(base, baseSlots);
    const heirsOf = baseSlots.map(() => new Set<number>());
    let offset = 0;
    let baseOffset = 0;
    const heirs = chars.map((char) => {
        const slot = char.live ? liveAt[offset++] : NO_SLOT;
        const was = char.base ? baseAt[baseOffset++] : NO_SLOT;
        if (was === NO_SLOT) {
            return null;
        }
        if (slot !== NO_SLOT) {
            heirsOf[was].add(slot);
        }
        return heirsOf[was];
    });
    // One typed over whole lives on in the slot that took its name.
    baseSlots.forEach(({ id }, i) => {
        if (heirsOf[i].size === 0) {
            const heir = slots.findIndex((slot) => slot.id === id);
            if (heir !== -1) {
                heirsOf[i].add(heir);
            }
        }
    });
    return { heirs, liveAt };
}

/**
 * The slot each offset of `source` is in. The line break after a slot is in
 * none: it parts the slot from the next one.
 */
function slotOffsets(
    source: string,
    slots: readonly PatchSlotNode[],
): readonly number[] {
    const out = new Array<number>(source.length).fill(NO_SLOT);
    slots.forEach(({ sourceText, span }, i) => {
        out.fill(i, span.start, span.start + sourceText.trimEnd().length);
    });
    return out;
}

/** For each offset, the nearest slot at or before it, and at or after it. */
function neighbours(slotAt: readonly number[]): [number[], number[]] {
    const nearest = (offsets: readonly number[]) => {
        let last = NO_SLOT;
        return offsets.map((slot) => (last = slot === NO_SLOT ? last : slot));
    };
    return [nearest(slotAt), nearest(slotAt.toReversed()).reverse()];
}

/**
 * The buffer with the slots in `rewound` as the view holds them: the text
 * deleted from the statements they were, and what sits right beside them. Text
 * between slots is the view's where both its neighbours are. `isStrict`
 * leaves out what the performer typed and others then deleted, which may sit
 * in the middle of what the view puts back.
 */
function compose(
    chars: readonly ViewChar[],
    { heirs, liveAt }: SlotMatches,
    rewound: ReadonlySet<number>,
    isStrict: boolean,
): Composed {
    const [before, after] = neighbours(liveAt);
    const isOpen = (slot: number) => slot === NO_SLOT || rewound.has(slot);
    let text = '';
    const slotOf: number[] = [];
    const isLive: boolean[] = [];
    let offset = 0;
    chars.forEach((char, i) => {
        const at = offset;
        let owner = liveAt[at] ?? NO_SLOT;
        let fromView: boolean;
        if (char.live) {
            fromView =
                owner === NO_SLOT
                    ? isOpen(before[at]) && isOpen(after[at])
                    : rewound.has(owner);
            offset += 1;
        } else {
            const candidates = heirs[i] ?? [liveAt[at - 1] ?? NO_SLOT, owner];
            owner = [...candidates].find((s) => rewound.has(s)) ?? NO_SLOT;
            fromView = owner !== NO_SLOT && (char.base || !isStrict);
        }
        if (fromView ? char.view : char.live) {
            text += char.text;
            slotOf.push(owner);
            isLive.push(char.live);
        }
    });
    return { isLive, slotOf, text };
}

function syntaxRefusal(source: string, slots: readonly PatchSlotNode[]): Error {
    return patchRefusal(
        source,
        slots.flatMap(({ broken }) => (broken ? [broken.diagnostic] : [])),
    );
}
