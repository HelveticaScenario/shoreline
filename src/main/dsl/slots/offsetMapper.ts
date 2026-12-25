import { lcsPairs, pairSlots, type PatchDocumentTree } from '@shoreline/lang';
import { tokenizer, tokTypes, type TokenType } from 'acorn';

interface SourceToken {
    start: number;
    end: number;
    text: string;
    literal: boolean;
}

const MAX_TOKEN_LCS_CELLS = 250_000;

const LITERAL_TOKENS: ReadonlySet<TokenType> = new Set([
    tokTypes.string,
    tokTypes.template,
    tokTypes.invalidTemplate,
    tokTypes.regexp,
]);

/**
 * The JavaScript tokens of a slot's text, up to any TypeScript-only syntax
 * the tokenizer cannot read past.
 */
function tokenizeSlotSource(source: string): SourceToken[] {
    const tokens: SourceToken[] = [];
    try {
        for (const token of tokenizer(source, {
            allowAwaitOutsideFunction: true,
            allowReturnOutsideFunction: true,
            ecmaVersion: 'latest',
        })) {
            tokens.push({
                end: token.end,
                literal: LITERAL_TOKENS.has(token.type),
                start: token.start,
                text: source.slice(token.start, token.end),
            });
        }
    } catch {
        // Alignment covers the tokens read so far.
    }
    return tokens;
}

/** The last of `items` that `isReached` holds for, as it does for all before. */
function lastReached<T>(
    items: readonly T[],
    isReached: (item: T) => boolean,
): T | undefined {
    let count = 0;
    let end = items.length;
    while (count < end) {
        const middle = (count + end) >> 1;
        if (isReached(items[middle])) {
            count = middle + 1;
        } else {
            end = middle;
        }
    }
    return items[count - 1];
}

interface LocalOffsetMapper {
    readonly mapPoint: (localOffset: number) => number | null;
    readonly mapSpanEnd: (localOffset: number) => number | null;
}

/**
 * Aligns unchanged tokens between a committed slot slice and a valid live slot
 * slice (e.g. a track with another performer's edits still to play) so inline
 * UI anchors and unchanged pattern spans survive uncommitted edits elsewhere in
 * the same slot.
 */
function buildAlignedLocalOffsetMapper(
    committedText: string,
    liveText: string,
): LocalOffsetMapper {
    const cToks = tokenizeSlotSource(committedText);
    const lToks = tokenizeSlotSource(liveText);

    let prefix = 0;
    const minLen = Math.min(cToks.length, lToks.length);
    while (prefix < minLen && cToks[prefix].text === lToks[prefix].text) {
        prefix += 1;
    }

    let cEnd = cToks.length;
    let lEnd = lToks.length;
    while (
        cEnd > prefix &&
        lEnd > prefix &&
        cToks[cEnd - 1].text === lToks[lEnd - 1].text
    ) {
        cEnd -= 1;
        lEnd -= 1;
    }

    const matches: Array<{ ci: number; li: number }> = [];
    for (let k = 0; k < prefix; k++) {
        matches.push({ ci: k, li: k });
    }

    const midC = cEnd - prefix;
    const midL = lEnd - prefix;
    if (midC > 0 && midL > 0 && midC * midL <= MAX_TOKEN_LCS_CELLS) {
        for (const { ci, li } of lcsPairs(
            midC,
            midL,
            (i, j) => cToks[prefix + i].text === lToks[prefix + j].text,
        )) {
            matches.push({ ci: prefix + ci, li: prefix + li });
        }
    }

    const suffixLen = cToks.length - cEnd;
    for (let k = 0; k < suffixLen; k++) {
        matches.push({ ci: cEnd + k, li: lEnd + k });
    }

    const exactSpans = matches.map(({ ci, li }) => ({
        cEnd: cToks[ci].end,
        cStart: cToks[ci].start,
        lStart: lToks[li].start,
    }));

    // Unambiguous 1-to-1 non-literal token swaps (e.g. `kick` -> `_kick` mute
    // prefix or `kick$2` routing) preserve call/VU anchor starts without
    // mis-mapping offsets inside changed pattern/string literals.
    const pointMaps = new Map<number, number>();
    const bounds = [
        { ci: -1, li: -1 },
        ...matches,
        { ci: cToks.length, li: lToks.length },
    ];
    for (let b = 0; b < bounds.length - 1; b++) {
        const cGapStart = bounds[b].ci + 1;
        const cGapEnd = bounds[b + 1].ci;
        const lGapStart = bounds[b].li + 1;
        const lGapEnd = bounds[b + 1].li;
        if (cGapEnd - cGapStart === 1 && lGapEnd - lGapStart === 1) {
            const cTok = cToks[cGapStart];
            const lTok = lToks[lGapStart];
            if (!cTok.literal && !lTok.literal) {
                pointMaps.set(cTok.start, lTok.start);
            }
        }
    }

    return {
        mapPoint(localOffset: number): number | null {
            const seg = lastReached(
                exactSpans,
                ({ cStart }) => cStart <= localOffset,
            );
            return seg && localOffset < seg.cEnd
                ? seg.lStart + (localOffset - seg.cStart)
                : (pointMaps.get(localOffset) ?? null);
        },
        mapSpanEnd(localOffset: number): number | null {
            const seg = lastReached(
                exactSpans,
                ({ cStart }) => cStart < localOffset,
            );
            return seg && localOffset <= seg.cEnd
                ? seg.lStart + (localOffset - seg.cStart)
                : null;
        },
    };
}

interface OffsetMapper {
    readonly mapOffset: (offset: number) => number | null;
    /**
     * Maps a span whose ends both align. With `sameText` (the default) the
     * span must also read the same on both sides, so a span over an edited
     * pattern is dropped rather than pointing into different text.
     */
    readonly mapSpan: (
        start: number,
        end: number,
        sameText?: boolean,
    ) => { start: number; end: number } | null;
}

export function buildOffsetMapper(
    from: PatchDocumentTree,
    to: PatchDocumentTree,
): OffsetMapper {
    const pairs = pairSlots(from.slots, to.slots);
    const slots = from.slots.map((slot) => {
        const { sourceText, span } = slot;
        const now = pairs.get(slot);
        const isSame = now?.sourceText === sourceText;
        let aligned: LocalOffsetMapper | null = null;
        return {
            /** Maps offsets in the slot's text, or null when it cannot be aligned. */
            align: (): LocalOffsetMapper | null => {
                if (!isSame && now && !now.broken) {
                    aligned ??= buildAlignedLocalOffsetMapper(
                        sourceText,
                        now.sourceText,
                    );
                }
                return aligned;
            },
            isSame,
            now: now?.sourceText ?? '',
            sourceText,
            span,
            start: now?.span.start ?? 0,
        };
    });
    const slotWith = (start: number, end: number) => {
        const slot = lastReached(slots, ({ span }) => span.start <= start);
        return slot && end <= slot.span.end ? slot : undefined;
    };
    const mapOffset = (offset: number): number | null => {
        const slot = slotWith(offset, offset);
        if (!slot) {
            return null;
        }
        const at = offset - slot.span.start;
        const mapped = slot.isSame ? at : (slot.align()?.mapPoint(at) ?? null);
        return mapped === null ? null : slot.start + mapped;
    };
    const mapSpan = (
        start: number,
        end: number,
        sameText = true,
    ): { start: number; end: number } | null => {
        const slot = slotWith(start, end);
        if (!slot) {
            return null;
        }
        const first = start - slot.span.start;
        const last = end - slot.span.start;
        if (slot.isSame) {
            return { end: slot.start + last, start: slot.start + first };
        }
        const local = slot.align();
        const mappedStart = local?.mapPoint(first) ?? null;
        const mappedEnd =
            end === start ? mappedStart : (local?.mapSpanEnd(last) ?? null);
        if (
            mappedStart === null ||
            mappedEnd === null ||
            mappedEnd < mappedStart ||
            (sameText &&
                slot.sourceText.slice(first, last) !==
                    slot.now.slice(mappedStart, mappedEnd))
        ) {
            return null;
        }
        return {
            end: slot.start + mappedEnd,
            start: slot.start + mappedStart,
        };
    };
    return { mapOffset, mapSpan };
}
