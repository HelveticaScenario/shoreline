import {
    buildPatchDocumentTree,
    LineIndex,
    parseShoreline,
    type PatchDocumentTree,
    type PatchLocation,
    type ResolvedInterpolation,
    type SourceSpan,
} from '@shoreline/lang';
import type { DSLExecutionResult } from '../executor';
import { ARGUMENT_SPANS_KEY } from '../factories';
import type { AssembledSlotRange, CommittedSlot } from '../slotRegistry';
import { buildOffsetMapper } from './offsetMapper';

/**
 * The slots of a program an execution's locations are in, where each sits in
 * it, and its text.
 */
export interface LocationFrame {
    readonly slots: readonly Pick<CommittedSlot, 'id' | 'sourceText'>[];
    readonly ranges: readonly AssembledSlotRange[];
    readonly text: string;
}

export function treeFrame(tree: PatchDocumentTree): LocationFrame {
    return {
        ranges: tree.slots.map((slot) => ({
            end: slot.span.end,
            id: slot.id,
            start: slot.span.start,
        })),
        slots: tree.slots,
        text: tree.source,
    };
}

/**
 * `parts` with the literals they name moved by `mapSpan`, without any whose
 * literal, or one named inside it, has no place.
 */
function remapInterpolations(
    parts: readonly ResolvedInterpolation[],
    mapSpan: (start: number, end: number) => SourceSpan | null,
): ResolvedInterpolation[] {
    return parts.flatMap(({ constLiteralSpan, nestedResolutions, ...part }) => {
        const mapped = mapSpan(constLiteralSpan.start, constLiteralSpan.end);
        const nested =
            nestedResolutions &&
            remapInterpolations(nestedResolutions, mapSpan);
        return mapped && nested?.length === nestedResolutions?.length
            ? [
                  {
                      ...part,
                      constLiteralSpan: mapped,
                      ...(nested && { nestedResolutions: nested }),
                  },
              ]
            : [];
    });
}

export function editorTreeOf(source: string): PatchDocumentTree {
    return buildPatchDocumentTree(parseShoreline(source));
}

/**
 * Remaps the source offsets and lines of `execution`, which are in `from`'s
 * program, onto `to.source`. Locations in slots `to` lacks, or in changed
 * text that cannot be aligned, are dropped.
 */
export function remapLocations(
    execution: DSLExecutionResult,
    from: LocationFrame,
    to: PatchDocumentTree,
): void {
    const { mapOffset, mapSpan } = buildOffsetMapper(from, to);
    execution.locatedIn = to.source;
    const toLines = new LineIndex(to.source);

    const remapLoc = <T extends PatchLocation>(loc: T): T | undefined => {
        const mapped = mapOffset(loc.offset);
        if (mapped === null) {
            return undefined;
        }
        const pos = toLines.positionAt(mapped);
        return {
            ...loc,
            column: pos.character + 1,
            line: pos.line + 1,
            offset: mapped,
        };
    };

    const nextSourceLocationMap = new Map(execution.sourceLocationMap);
    for (const [id, loc] of execution.sourceLocationMap) {
        const remapped = remapLoc(loc);
        if (remapped) {
            nextSourceLocationMap.set(id, remapped);
        } else {
            nextSourceLocationMap.delete(id);
        }
    }
    execution.sourceLocationMap = nextSourceLocationMap;

    const fromLines = new LineIndex(from.text);
    const nextCallEndLines: Record<number, number> = {};
    for (const [anchorStr, endLine] of Object.entries(execution.callEndLines)) {
        const anchor = Number(anchorStr);
        const mapped = mapOffset(anchor);
        if (mapped === null) {
            continue;
        }
        // The call's last token on its end line maps through the slot like
        // any span, so lines edited inside the call move its end.
        let callEnd = fromLines.offsetAt(endLine - 1, Number.MAX_SAFE_INTEGER);
        while (callEnd > anchor && /\s/.test(from.text[callEnd - 1])) {
            callEnd -= 1;
        }
        const mappedCall =
            callEnd > anchor ? mapSpan(anchor, callEnd, false) : null;
        nextCallEndLines[mapped] = mappedCall
            ? toLines.positionAt(mappedCall.end).line + 1
            : endLine +
              (toLines.positionAt(mapped).line -
                  fromLines.positionAt(anchor).line);
    }
    execution.callEndLines = nextCallEndLines;

    const nextInterpolations: typeof execution.interpolationResolutions = {};
    for (const [spanKey, parts] of Object.entries(
        execution.interpolationResolutions,
    )) {
        const [startStr, endStr] = spanKey.split(':');
        const mapped = mapSpan(Number(startStr), Number(endStr));
        if (mapped !== null) {
            nextInterpolations[`${mapped.start}:${mapped.end}`] =
                remapInterpolations(parts, mapSpan);
        }
    }
    execution.interpolationResolutions = nextInterpolations;

    for (const meter of execution.patch.vuMeters) {
        const withLoc = meter as { sourceLocation?: PatchLocation };
        if (withLoc.sourceLocation) {
            withLoc.sourceLocation = remapLoc(withLoc.sourceLocation);
        }
    }

    for (const slider of execution.sliders) {
        if (slider.sourceLocation) {
            slider.sourceLocation = remapLoc(slider.sourceLocation);
        }
    }
    for (const button of execution.buttons) {
        if (button.sourceLocation) {
            button.sourceLocation = remapLoc(button.sourceLocation);
        }
    }
    for (const eq of execution.eqPanels) {
        if (eq.sourceLocation) {
            eq.sourceLocation = remapLoc(eq.sourceLocation);
        }
    }
    for (const kf of execution.keyframesPanels) {
        if (kf.sourceLocation) {
            kf.sourceLocation = remapLoc(kf.sourceLocation);
        }
    }
    for (const pr of execution.pianorolls) {
        if (pr.sourceLocation) {
            pr.sourceLocation = remapLoc(pr.sourceLocation);
        }
    }
    for (const scope of execution.patch.scopes) {
        const withLoc = scope as { sourceLocation?: PatchLocation };
        if (withLoc.sourceLocation) {
            withLoc.sourceLocation = remapLoc(withLoc.sourceLocation);
        }
    }
    for (const preview of execution.videoPreviews) {
        if (preview.sourceLocation) {
            preview.sourceLocation = remapLoc(preview.sourceLocation);
        }
    }
    execution.outputResolutions = execution.outputResolutions.flatMap((rec) => {
        const mapped = mapOffset(rec.callAnchor);
        return mapped !== null ? [{ ...rec, callAnchor: mapped }] : [];
    });
    execution.moduleChannels = execution.moduleChannels.flatMap((rec) => {
        const mapped = mapOffset(rec.callAnchor);
        return mapped !== null ? [{ ...rec, callAnchor: mapped }] : [];
    });

    for (const mod of execution.patch.modules) {
        const params = mod.params as Record<string, unknown> | undefined;
        if (!params || !(ARGUMENT_SPANS_KEY in params)) {
            continue;
        }
        const rawSpans = params[ARGUMENT_SPANS_KEY];
        if (!rawSpans || typeof rawSpans !== 'object') {
            continue;
        }
        const nextSpans: Record<string, { start: number; end: number }> = {};
        let count = 0;
        for (const [key, value] of Object.entries(
            rawSpans as Record<string, unknown>,
        )) {
            if (
                value &&
                typeof value === 'object' &&
                typeof (value as { start?: unknown }).start === 'number' &&
                typeof (value as { end?: unknown }).end === 'number'
            ) {
                const span = value as { start: number; end: number };
                const mapped = mapSpan(span.start, span.end);
                if (mapped !== null) {
                    nextSpans[key] = mapped;
                    count += 1;
                }
            }
        }
        if (count > 0) {
            params[ARGUMENT_SPANS_KEY] = nextSpans;
        } else {
            delete params[ARGUMENT_SPANS_KEY];
        }
    }
}
