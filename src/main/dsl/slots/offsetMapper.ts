import { lcsPairs, type PatchDocumentTree } from '@shoreline/lang';
import { tokenizer, tokTypes, type TokenType } from 'acorn';
import type { LocationFrame } from './locationRemap';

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

interface LocalOffsetMapper {
    readonly mapPoint: (localOffset: number) => number | null;
    readonly mapSpanEnd: (localOffset: number) => number | null;
}

/**
 * Aligns unchanged tokens between a committed slot slice and a valid live slot
 * slice (e.g. a partially-spliced multiplayer track) so inline UI anchors and
 * unchanged pattern spans survive uncommitted edits elsewhere in the same slot.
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
            let lo = 0;
            let hi = exactSpans.length - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                const seg = exactSpans[mid];
                if (localOffset < seg.cStart) {
                    hi = mid - 1;
                } else if (localOffset >= seg.cEnd) {
                    lo = mid + 1;
                } else {
                    return seg.lStart + (localOffset - seg.cStart);
                }
            }
            return pointMaps.get(localOffset) ?? null;
        },
        mapSpanEnd(localOffset: number): number | null {
            let lo = 0;
            let hi = exactSpans.length - 1;
            while (lo <= hi) {
                const mid = (lo + hi) >> 1;
                const seg = exactSpans[mid];
                if (localOffset <= seg.cStart) {
                    hi = mid - 1;
                } else if (localOffset > seg.cEnd) {
                    lo = mid + 1;
                } else {
                    return seg.lStart + (localOffset - seg.cStart);
                }
            }
            return null;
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
    from: LocationFrame,
    tree: PatchDocumentTree,
): OffsetMapper {
    const rangeById = new Map(from.ranges.map((r) => [r.id, r]));
    const ranges: {
        assembledStart: number;
        assembledEnd: number;
        delta: number;
        synced: boolean;
        liveStart: number;
        committedText: string;
        liveText: string | null;
        localMapper?: LocalOffsetMapper;
    }[] = [];
    for (const snap of from.slots) {
        const range = rangeById.get(snap.id);
        if (!range) {
            continue;
        }
        const live = tree.byId.get(snap.id);
        const synced = Boolean(live && live.sourceText === snap.sourceText);
        const alignable = Boolean(!synced && live && live.validity === 'valid');
        ranges.push({
            assembledEnd: range.end,
            assembledStart: range.start,
            committedText: snap.sourceText,
            delta: synced && live ? live.span.start - range.start : 0,
            liveStart: live ? live.span.start : 0,
            liveText: alignable && live ? live.sourceText : null,
            synced,
        });
    }
    const ensureLocalMapper = (
        r: (typeof ranges)[number],
    ): LocalOffsetMapper | null => {
        if (r.liveText === null) {
            return null;
        }
        r.localMapper ??= buildAlignedLocalOffsetMapper(
            r.committedText,
            r.liveText,
        );
        return r.localMapper;
    };
    const mapOffset = (offset: number): number | null => {
        for (const r of ranges) {
            if (offset >= r.assembledStart && offset <= r.assembledEnd) {
                if (r.synced) {
                    return offset + r.delta;
                }
                const local = ensureLocalMapper(r);
                if (!local) {
                    return null;
                }
                const mappedLocal = local.mapPoint(offset - r.assembledStart);
                return mappedLocal !== null ? r.liveStart + mappedLocal : null;
            }
        }
        return null;
    };
    const mapSpan = (
        start: number,
        end: number,
        sameText = true,
    ): { start: number; end: number } | null => {
        for (const r of ranges) {
            if (start >= r.assembledStart && end <= r.assembledEnd) {
                if (r.synced) {
                    return { end: end + r.delta, start: start + r.delta };
                }
                const local = ensureLocalMapper(r);
                if (!local) {
                    return null;
                }
                const mappedStart = local.mapPoint(start - r.assembledStart);
                const mappedEnd =
                    end === start
                        ? mappedStart
                        : local.mapSpanEnd(end - r.assembledStart);
                if (
                    mappedStart === null ||
                    mappedEnd === null ||
                    mappedEnd < mappedStart ||
                    (sameText &&
                        r.committedText.slice(
                            start - r.assembledStart,
                            end - r.assembledStart,
                        ) !== r.liveText!.slice(mappedStart, mappedEnd))
                ) {
                    return null;
                }
                return {
                    end: r.liveStart + mappedEnd,
                    start: r.liveStart + mappedStart,
                };
            }
        }
        return null;
    };
    return { mapOffset, mapSpan };
}
