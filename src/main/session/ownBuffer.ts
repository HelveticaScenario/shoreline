import {
    applyEdits,
    type PatchDocumentTree,
    type PatchSlotNode,
    type SourceSpan,
} from '@shoreline/lang';
import { patchRefusal } from '../dsl/patchRefusal';
import { isSlotBroken, parseTree } from './hostFacetStamps';
import type { AuthorView } from './peerEditHistory';

/** Live text taken from a performer's view, and the broken slots it covers. */
interface Rewound {
    live: SourceSpan;
    view: SourceSpan;
    broken: PatchSlotNode[];
}

const overlaps = (a: SourceSpan, b: SourceSpan) =>
    a.start < b.end && b.start < a.end;

const covers = (outer: SourceSpan, inner: SourceSpan) =>
    outer.start <= inner.start && inner.end <= outer.end;

const union = (a: SourceSpan, b: SourceSpan): SourceSpan => ({
    end: Math.max(a.end, b.end),
    start: Math.min(a.start, b.start),
});

/**
 * The playing buffer as one performer left it. Each slot that does not parse
 * is taken from `view()`, the buffer without the edits others made since it
 * last parsed, so no one else's broken code reaches the run; every other slot
 * keeps its live text, whose facets the claims divide between performers. A
 * syntax error left after that is the performer's own and throws the refusal
 * that names it.
 */
export function ownBuffer(
    source: string,
    liveTree: PatchDocumentTree,
    view: () => AuthorView | null,
): { source: string; tree: PatchDocumentTree } {
    const brokenLive = liveTree.slots.filter(isSlotBroken);
    if (brokenLive.length === 0) {
        return { source, tree: liveTree };
    }
    const own = view();
    if (!own) {
        throw syntaxRefusal(source, brokenLive);
    }
    const rewound = rewoundRegions(liveTree, own);
    const edited = applyEdits(
        source,
        rewound.map((r) => ({
            ...r.live,
            text: own.text.slice(r.view.start, r.view.end),
        })),
    );
    const tree = parseTree(edited.text);
    const stillBroken = tree.slots.filter(isSlotBroken);
    if (stillBroken.length === 0) {
        return { source: edited.text, tree };
    }
    const named = rewound
        .filter((_, i) =>
            stillBroken.some((slot) => overlaps(slot.span, edited.spans[i])),
        )
        .flatMap((r) => r.broken);
    throw syntaxRefusal(source, named.length > 0 ? named : brokenLive);
}

function syntaxRefusal(source: string, slots: readonly PatchSlotNode[]): Error {
    const diagnostics = slots.flatMap((slot) => slot.diagnostics);
    return diagnostics.length > 0
        ? patchRefusal(source, diagnostics)
        : new Error('DSL execution error: syntax error');
}

/**
 * The live regions to take from `view`, one per run of broken slots. Text
 * only the view holds sits between two live characters, and which statement
 * owns it only the view's own parse can tell: a region grows until the live slots
 * and the view's statements it covers cover each other.
 */
function rewoundRegions(
    liveTree: PatchDocumentTree,
    view: AuthorView,
): Rewound[] {
    const viewSlots = parseTree(view.text).slots;
    const mapped = liveTree.slots.map((slot) => ({
        at: {
            end: view.fromLive(slot.span.end, 'end'),
            start: view.fromLive(slot.span.start, 'start'),
        },
        slot,
    }));
    const regions: Rewound[] = [];
    for (const seed of mapped.filter((m) => isSlotBroken(m.slot))) {
        let live = seed.slot.span;
        let at = seed.at;
        let grown = true;
        while (grown) {
            grown = false;
            for (const v of viewSlots) {
                if (overlaps(v.span, at) && !covers(at, v.span)) {
                    at = union(at, v.span);
                    grown = true;
                }
            }
            for (const m of mapped) {
                if (
                    overlaps(m.at, at) &&
                    !(covers(live, m.slot.span) && covers(at, m.at))
                ) {
                    live = union(live, m.slot.span);
                    at = union(at, m.at);
                    grown = true;
                }
            }
        }
        regions.push({
            broken: mapped
                .filter(
                    (m) => isSlotBroken(m.slot) && overlaps(m.slot.span, live),
                )
                .map((m) => m.slot),
            live,
            view: at,
        });
    }
    return mergeOverlapping(regions);
}

function mergeOverlapping(regions: readonly Rewound[]): Rewound[] {
    const out: Rewound[] = [];
    for (const r of regions.toSorted((a, b) => a.live.start - b.live.start)) {
        const last = out.at(-1);
        if (
            last &&
            (overlaps(last.live, r.live) || overlaps(last.view, r.view))
        ) {
            out[out.length - 1] = {
                broken: [...new Set([...last.broken, ...r.broken])],
                live: union(last.live, r.live),
                view: union(last.view, r.view),
            };
        } else {
            out.push(r);
        }
    }
    return out;
}
