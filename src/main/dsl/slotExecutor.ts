import type {
    ModuleSchema,
    PatchGraph,
    PatchSlotSpec,
    ValidationError,
} from '@modular/core';
import {
    buildPatchDocumentTree,
    buildRunTable,
    isTrackSlotKind,
    LineIndex,
    lowerSlotsForRuntime,
    parseShoreline,
    unrunnableForms,
    type CompiledPatch,
    type PatchDocumentTree,
    type PatchLocation,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import { errorSourceLocation, lineSuffix } from './captureSourceLocation';
import {
    executePatchScript,
    type DSLExecutionOptions,
    type DSLExecutionResult,
} from './executor';
import { ARGUMENT_SPANS_KEY } from './factories';
import {
    assembleCommittedSource,
    type CommittedSlot,
    type PatchUpdateDiff,
    type SlotMergePlan,
    type SlotRegistry,
    type SlotStatusEntry,
} from './slotRegistry';
import type { Sl2SlotError } from '../../shared/dsl/slotTypes';

export type { Sl2SlotError };

export interface Sl2TranspileResult {
    status: 'ok';
    jsCode: string;
    sourceMapText: string;
}

export interface Sl2SubprogramTranspiler {
    transpile(
        loweredCode: string,
    ): Promise<
        | Sl2TranspileResult
        | { status: 'refused'; diagnostics: ShorelineDiagnostic[] }
        | { status: 'unavailable'; reason: string }
    >;
}

export interface Sl2SubprogramOptions extends Omit<
    DSLExecutionOptions,
    'slotRunner' | 'extraTrackNames' | 'skipFinalize'
> {
    /** Optional slot subset to commit (e.g. multiplayer user's claimed slots). */
    targetSlotIds?: ReadonlySet<string>;
    /**
     * Optional live editor text when `source` is a Host-assembled committed
     * multiplayer snapshot that differs from the local editor buffer; remaps
     * returned UI/LSP coordinates onto `editorSource`.
     */
    editorSource?: string;
    /** Optional graph validator (e.g. Rust `validatePatchGraph`) for per-slot validation isolation. */
    validatePatch?: (patch: PatchGraph) => readonly ValidationError[];
    /**
     * When true (default), commits `nextCommitted` into `registry` immediately
     * upon success. Set false when the caller commits only after an async race
     * guard (`patchRuns.run`).
     */
    autoCommit?: boolean;
}

export type Sl2SubprogramResult =
    | {
          status: 'ok';
          /** True when one or more slots were stale, hole, pinned, or excluded by scope. */
          partial: boolean;
          execution: DSLExecutionResult;
          diff: PatchUpdateDiff;
          slotStatuses: readonly SlotStatusEntry[];
          slotErrors: readonly Sl2SlotError[];
          diagnostics: readonly ShorelineDiagnostic[];
          nextCommitted: ReadonlyMap<string, CommittedSlot>;
          tree: PatchDocumentTree;
          /** Remap UI/LSP coordinates on `execution` onto a live `editorSource` that differs from `source`. */
          remapForEditor: (editorSource: string) => void;
      }
    | {
          status: 'refused';
          diagnostics: readonly ShorelineDiagnostic[];
          slotStatuses: readonly SlotStatusEntry[];
          slotErrors: readonly Sl2SlotError[];
          diff: PatchUpdateDiff;
          tree: PatchDocumentTree;
      }
    | {
          status: 'unavailable';
          reason: string;
      };

const DSL_LINE_TEXT = /\bat line \d+|\(line \d+\)/;

function formatSlotError(error: unknown): string {
    const message =
        typeof error === 'object' &&
        error !== null &&
        typeof (error as { message?: unknown }).message === 'string'
            ? (error as { message: string }).message
            : String(error);
    return DSL_LINE_TEXT.test(message)
        ? message
        : message + lineSuffix(errorSourceLocation(error));
}

function collectSlotErrors(
    statuses: readonly SlotStatusEntry[],
): Sl2SlotError[] {
    const out: Sl2SlotError[] = [];
    for (const entry of statuses) {
        if (entry.reason && entry.reason !== 'unclaimed') {
            out.push({
                message: entry.message ?? entry.reason,
                name: entry.name,
                slotId: entry.id,
            });
        }
    }
    return out;
}

interface AssembledSlotRange {
    id: string;
    start: number;
    end: number;
}

function buildAssembledSlotRanges(
    orderedCommitted: readonly CommittedSlot[],
): AssembledSlotRange[] {
    const ranges: AssembledSlotRange[] = [];
    let cursor = 0;
    for (let i = 0; i < orderedCommitted.length; i++) {
        if (i > 0) {
            cursor += 1; // '\n' separator
        }
        const snap = orderedCommitted[i];
        const start = cursor;
        const end = cursor + snap.sourceText.length;
        cursor = end;
        ranges.push({ end, id: snap.id, start });
    }
    return ranges;
}

function slotIdAtOffset(
    ranges: readonly AssembledSlotRange[],
    offset: number | undefined,
): string | null {
    if (offset === undefined) {
        return null;
    }
    for (const r of ranges) {
        if (
            offset >= r.start &&
            (r.start === r.end ? offset === r.end : offset < r.end)
        ) {
            return r.id;
        }
    }
    return null;
}

/**
 * Attaches first-class `PatchSlotSpec[]` ownership records to `patch.slots`
 * from the committed slot list and resolves `slotId` on `patch.controlGroups`.
 * Every `<bindingName>/*` module is assigned to at most one slot (disjoint).
 */
function attachPatchSlots(
    execution: DSLExecutionResult,
    orderedCommitted: readonly CommittedSlot[],
    sourceRanges?: readonly AssembledSlotRange[],
): void {
    const { patch } = execution;
    const committedIds = new Set(orderedCommitted.map((s) => s.id));
    const ranges = sourceRanges ?? buildAssembledSlotRanges(orderedCommitted);
    const slotSpecs: PatchSlotSpec[] = [];
    const byName = new Map<string, PatchSlotSpec>();
    const byId = new Map<string, PatchSlotSpec>();

    for (const snap of orderedCommitted) {
        const spec: PatchSlotSpec = {
            hardDeps: snap.hardDeps.filter((dep) => committedIds.has(dep)),
            id: snap.id,
            kind: snap.kind,
            moduleIds: [],
            ...(snap.name ? { name: snap.name } : {}),
            symbolicDeps: snap.symbolicDeps.filter((dep) =>
                committedIds.has(dep),
            ),
        };
        slotSpecs.push(spec);
        byId.set(spec.id, spec);
        if (snap.name) {
            byName.set(snap.name, spec);
        }
    }

    for (const mod of patch.modules) {
        if (mod.id.startsWith('__')) {
            continue;
        }
        // Prefer the explicit `__sl_in(...)` binding prefix first so modules
        // created inside shared helper functions belong to the calling track/slot
        // rather than the helper's declaration site.
        let owner: PatchSlotSpec | undefined;
        const slash = mod.id.indexOf('/');
        if (slash > 0) {
            const prefix = mod.id.slice(0, slash);
            owner =
                byName.get(prefix) ??
                byId.get(prefix) ??
                byId.get(`setting:${prefix}`) ??
                byId.get(`call:${prefix}`);
        }
        if (!owner) {
            const locOffset = execution.sourceLocationMap.get(mod.id)?.offset;
            const byOffsetId = slotIdAtOffset(ranges, locOffset);
            owner = byOffsetId ? byId.get(byOffsetId) : undefined;
        }
        if (owner) {
            owner.moduleIds.push(mod.id);
        }
    }

    patch.slots = slotSpecs;

    if (patch.controlGroups) {
        const controlOffsetByModuleId = new Map<string, number>();
        for (const control of [...execution.sliders, ...execution.buttons]) {
            if (control.sourceLocation) {
                controlOffsetByModuleId.set(
                    control.moduleId,
                    control.sourceLocation.offset,
                );
            }
        }
        for (const group of patch.controlGroups) {
            let resolvedId: string | null = null;
            for (const modId of group.controlModuleIds) {
                const id = slotIdAtOffset(
                    ranges,
                    controlOffsetByModuleId.get(modId),
                );
                if (id && byId.has(id)) {
                    resolvedId = id;
                    break;
                }
            }
            if (!resolvedId && group.path.length > 0) {
                const owner = byName.get(group.path[group.path.length - 1]);
                if (owner) {
                    resolvedId = owner.id;
                }
            }
            if (resolvedId) {
                group.slotId = resolvedId;
            }
        }
    }
}

function slotIdForModuleId(
    moduleId: string,
    tree: PatchDocumentTree,
): string | null {
    if (moduleId === 'ROOT_CLOCK') {
        for (const callee of ['$setGroove', '$setTempo', '$setTimeSignature']) {
            const setting = tree.byId.get(`setting:${callee}`);
            if (setting) {
                return setting.id;
            }
        }
        return null;
    }
    if (moduleId === '__vuGain_main') {
        return tree.byId.get('setting:$setMainGain')?.id ?? null;
    }
    const slash = moduleId.indexOf('/');
    if (slash > 0) {
        const bindingName = moduleId.slice(0, slash);
        const byName = tree.byName.get(bindingName);
        if (byName) {
            return byName.id;
        }
        const bySetting = tree.byId.get(`setting:${bindingName}`);
        if (bySetting) {
            return bySetting.id;
        }
        const byCall = tree.byId.get(`call:${bindingName}`);
        if (byCall) {
            return byCall.id;
        }
    }
    return null;
}

interface SourceToken {
    start: number;
    end: number;
    text: string;
    literal: boolean;
}

const MAX_TOKEN_LCS_CELLS = 250_000;

function tokenizeSlotSource(source: string): SourceToken[] {
    const tokens: SourceToken[] = [];
    const len = source.length;
    let i = 0;

    while (i < len) {
        const ch = source[i];
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i += 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '/') {
            const nl = source.indexOf('\n', i + 2);
            i = nl === -1 ? len : nl + 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            i = close === -1 ? len : close + 2;
            continue;
        }
        if (ch === "'" || ch === '"') {
            const start = i;
            const quote = ch;
            i += 1;
            while (i < len) {
                const c = source[i];
                if (c === '\\') {
                    i += 2;
                    continue;
                }
                if (c === quote) {
                    i += 1;
                    break;
                }
                if (c === '\n') {
                    break;
                }
                i += 1;
            }
            tokens.push({
                end: i,
                literal: true,
                start,
                text: source.slice(start, i),
            });
            continue;
        }
        if (ch === '`') {
            const start = i;
            i += 1;
            let braceDepth = 0;
            while (i < len) {
                const c = source[i];
                if (c === '\\') {
                    i += 2;
                    continue;
                }
                if (c === '$' && source[i + 1] === '{') {
                    braceDepth += 1;
                    i += 2;
                    continue;
                }
                if (braceDepth > 0) {
                    if (c === '{') {
                        braceDepth += 1;
                    } else if (c === '}') {
                        braceDepth -= 1;
                    }
                    i += 1;
                    continue;
                }
                if (c === '`') {
                    i += 1;
                    break;
                }
                i += 1;
            }
            tokens.push({
                end: i,
                literal: true,
                start,
                text: source.slice(start, i),
            });
            continue;
        }
        if (/[A-Za-z_$]/.test(ch)) {
            const start = i;
            i += 1;
            while (i < len && /[\w$]/.test(source[i])) {
                i += 1;
            }
            tokens.push({
                end: i,
                literal: false,
                start,
                text: source.slice(start, i),
            });
            continue;
        }
        if (/\d/.test(ch)) {
            const start = i;
            i += 1;
            while (i < len && /\d/.test(source[i])) {
                i += 1;
            }
            if (source[i] === '.' && /\d/.test(source[i + 1] ?? '')) {
                i += 1;
                while (i < len && /\d/.test(source[i])) {
                    i += 1;
                }
            }
            tokens.push({
                end: i,
                literal: false,
                start,
                text: source.slice(start, i),
            });
            continue;
        }
        tokens.push({ end: i + 1, literal: false, start: i, text: ch });
        i += 1;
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
        const dp: Int32Array[] = Array.from(
            { length: midC + 1 },
            () => new Int32Array(midL + 1),
        );
        for (let i = midC - 1; i >= 0; i--) {
            const cText = cToks[prefix + i].text;
            const row = dp[i];
            const nextRow = dp[i + 1];
            for (let j = midL - 1; j >= 0; j--) {
                if (cText === lToks[prefix + j].text) {
                    row[j] = nextRow[j + 1] + 1;
                } else {
                    row[j] = nextRow[j] >= row[j + 1] ? nextRow[j] : row[j + 1];
                }
            }
        }
        let i = 0;
        let j = 0;
        while (i < midC && j < midL) {
            if (cToks[prefix + i].text === lToks[prefix + j].text) {
                matches.push({ ci: prefix + i, li: prefix + j });
                i += 1;
                j += 1;
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                i += 1;
            } else {
                j += 1;
            }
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
    readonly mapSpan: (
        start: number,
        end: number,
    ) => { start: number; end: number } | null;
}

function buildOffsetMapper(
    orderedCommitted: readonly CommittedSlot[],
    tree: PatchDocumentTree,
    sourceRanges?: readonly AssembledSlotRange[],
): OffsetMapper {
    const sourceRangeById = sourceRanges
        ? new Map(sourceRanges.map((r) => [r.id, r]))
        : null;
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
    let cursor = 0;
    for (let i = 0; i < orderedCommitted.length; i++) {
        if (i > 0) {
            cursor += 1; // '\n' separator
        }
        const snap = orderedCommitted[i];
        const explicitRange = sourceRangeById?.get(snap.id);
        const assembledStart = explicitRange ? explicitRange.start : cursor;
        const assembledEnd = explicitRange
            ? explicitRange.end
            : cursor + snap.sourceText.length;
        cursor += snap.sourceText.length;
        const live = tree.byId.get(snap.id);
        const synced = Boolean(live && live.sourceText === snap.sourceText);
        const alignable = Boolean(!synced && live && live.validity === 'valid');
        ranges.push({
            assembledEnd,
            assembledStart,
            committedText: snap.sourceText,
            delta: synced && live ? live.span.start - assembledStart : 0,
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
                    mappedEnd < mappedStart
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

/**
 * Remaps source offsets/lines produced from the assembled committed `.sl2`
 * program back to exact editor coordinates in `tree.source` for synced slots.
 */
function remapPartialLocations(
    execution: DSLExecutionResult,
    orderedCommitted: readonly CommittedSlot[],
    tree: PatchDocumentTree,
    sourceOverride?: {
        ranges: readonly AssembledSlotRange[];
        sourceText: string;
    },
): void {
    const { mapOffset, mapSpan } = buildOffsetMapper(
        orderedCommitted,
        tree,
        sourceOverride?.ranges,
    );
    const editorLines = new LineIndex(tree.source);

    const remapLoc = <T extends PatchLocation>(loc: T): T | undefined => {
        const mapped = mapOffset(loc.offset);
        if (mapped === null) {
            return undefined;
        }
        const pos = editorLines.positionAt(mapped);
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

    const assembledLines = new LineIndex(
        sourceOverride?.sourceText ??
            orderedCommitted.map((s) => s.sourceText).join('\n'),
    );
    const nextCallEndLines: Record<number, number> = {};
    for (const [anchorStr, endLine] of Object.entries(execution.callEndLines)) {
        const anchor = Number(anchorStr);
        const mapped = mapOffset(anchor);
        if (mapped !== null) {
            const origStartLine = assembledLines.positionAt(anchor).line + 1;
            const mappedStartLine = editorLines.positionAt(mapped).line + 1;
            nextCallEndLines[mapped] =
                endLine + (mappedStartLine - origStartLine);
        }
    }
    execution.callEndLines = nextCallEndLines;

    const nextInterpolations: typeof execution.interpolationResolutions = {};
    for (const [spanKey, parts] of Object.entries(
        execution.interpolationResolutions,
    )) {
        const [startStr, endStr] = spanKey.split(':');
        const mapped = mapSpan(Number(startStr), Number(endStr));
        if (mapped !== null) {
            nextInterpolations[`${mapped.start}:${mapped.end}`] = parts;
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

function attributeValidationErrors(
    errors: readonly ValidationError[],
    plan: SlotMergePlan,
    tree: PatchDocumentTree,
    patchSlots?: readonly PatchSlotSpec[],
): Map<string, string> {
    const changed = new Set<string>([
        ...plan.diff.addedSlots,
        ...plan.diff.updatedSlots,
    ]);
    // A validation error in a dependent track triggered by an edited upstream
    // `const`/`statement` must also be attributable so the upstream cone holds.
    for (const id of [...changed]) {
        for (const depId of tree.transitiveHardDependents(id)) {
            changed.add(depId);
        }
    }
    const slotByModuleId = new Map<string, string>();
    if (patchSlots) {
        for (const spec of patchSlots) {
            for (const modId of spec.moduleIds) {
                slotByModuleId.set(modId, spec.id);
            }
        }
    }
    const attributed = new Map<string, string>();
    for (const err of errors) {
        const moduleId = err.moduleId;
        if (!moduleId) {
            continue;
        }
        const slotId =
            slotByModuleId.get(moduleId) ?? slotIdForModuleId(moduleId, tree);
        if (slotId && changed.has(slotId) && !attributed.has(slotId)) {
            attributed.set(slotId, `${err.field}: ${err.message}`);
        }
    }
    return attributed;
}

/**
 * Compiles and executes a `.sl2` patch using sub-program slot isolation:
 * - Syntax, validation, runtime, and Rust graph errors in one slot (and its
 *   hard `const` dependents) hold last-good audio via `registry` while
 *   unrelated tracks update live.
 * - Editing a `const` updates all valid dependents atomically and blocks if any
 *   dependent has errors.
 * - Deleting an upstream `const` or track still referenced by a `StaleRunning`
 *   slot pins its last-good snapshot until dependents update without it.
 */
export async function executeSl2Subprograms(
    source: string,
    schemas: ModuleSchema[],
    registry: SlotRegistry,
    transpiler: Sl2SubprogramTranspiler,
    options: Sl2SubprogramOptions = {},
): Promise<Sl2SubprogramResult> {
    const parsed = parseShoreline(source, { recover: true });
    const runTable = buildRunTable(parsed, schemas);
    const extraDiagnostics = [
        ...runTable.controlErrors,
        ...unrunnableForms(parsed),
    ];
    const tree = buildPatchDocumentTree(parsed, { extraDiagnostics });
    const allStaticDiagnostics: ShorelineDiagnostic[] = [
        ...tree.validation.diagnostics,
        ...extraDiagnostics,
    ];

    const runtimeSlots = tree.slots.filter((s) => s.kind !== 'type');
    const validRuntimeSlots = runtimeSlots.filter(
        (s) => s.validity === 'valid',
    );
    const hasStaticErrors = validRuntimeSlots.length < runtimeSlots.length;
    const isScopedRun = options.targetSlotIds !== undefined;

    const runtimeErrors = new Map<string, string>();

    // 1. Probe valid slots in isolation via `__sl_slot(...)`.
    // When the entire file is statically valid and unscoped, this single pass
    // also serves as the fast-path execution if zero slots fail.
    // Scoped runs skip this probe and execute the merged scoped candidate
    // directly in Step 2 so unclaimed broken slots never poison targeted slots.
    if (validRuntimeSlots.length > 0 && !isScopedRun) {
        const lowered = lowerSlotsForRuntime(tree);
        const emitted = await transpiler.transpile(lowered.code);
        if (emitted.status === 'unavailable') {
            return emitted;
        }
        if (emitted.status === 'refused') {
            // Transpile emit error on valid AST: fall back to refusing with diagnostics.
            const plan = registry.planMerge(
                tree,
                new Map(
                    validRuntimeSlots.map((s) => [
                        s.id,
                        emitted.diagnostics[0]?.message ?? 'Transpile error',
                    ]),
                ),
                options.targetSlotIds,
            );
            return {
                diagnostics: [...allStaticDiagnostics, ...emitted.diagnostics],
                diff: plan.diff,
                slotErrors: collectSlotErrors(plan.slotStatuses),
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }

        const extraTrackNames: string[] = [];
        for (const slot of tree.slots) {
            if (slot.name && isTrackSlotKind(slot.kind)) {
                extraTrackNames.push(slot.name);
            }
        }

        const compiledProbe: CompiledPatch = {
            dialect: 'sl',
            jsCode: emitted.jsCode,
            loweredCode: lowered.code,
            runTable,
            segments: lowered.segments,
            source,
            sourceMapText: emitted.sourceMapText,
            trackCallSpans: lowered.trackCallSpans,
        };

        const failedAtRuntime = new Set<string>();
        const canFastPath = !hasStaticErrors && !isScopedRun;

        try {
            const execution = executePatchScript(compiledProbe, schemas, {
                ...options,
                extraTrackNames,
                skipFinalize: () => !canFastPath || failedAtRuntime.size > 0,
                slotRunner: (slotId, _kind, hardDeps, fn) => {
                    if (hardDeps.some((dep) => failedAtRuntime.has(dep))) {
                        failedAtRuntime.add(slotId);
                        return;
                    }
                    try {
                        fn();
                    } catch (err) {
                        failedAtRuntime.add(slotId);
                        runtimeErrors.set(slotId, formatSlotError(err));
                    }
                },
            });

            if (canFastPath && failedAtRuntime.size === 0) {
                const tentativePlan = registry.planMerge(tree, runtimeErrors);
                const treeRanges: AssembledSlotRange[] = tree.slots.map(
                    (slot) => ({
                        end: slot.span.end,
                        id: slot.id,
                        start: slot.span.start,
                    }),
                );
                attachPatchSlots(
                    execution,
                    tentativePlan.orderedCommitted,
                    treeRanges,
                );
                const validationErrors = options.validatePatch
                    ? options.validatePatch(execution.patch)
                    : [];
                if (validationErrors.length === 0) {
                    if (options.autoCommit !== false) {
                        registry.commit(tentativePlan.nextCommitted);
                    }
                    if (
                        options.editorSource !== undefined &&
                        options.editorSource !== source
                    ) {
                        const editorTree = buildPatchDocumentTree(
                            parseShoreline(options.editorSource, {
                                cache: false,
                                recover: true,
                            }),
                        );
                        remapPartialLocations(
                            execution,
                            tentativePlan.orderedCommitted,
                            editorTree,
                            { ranges: treeRanges, sourceText: source },
                        );
                    }
                    return {
                        diagnostics: allStaticDiagnostics,
                        diff: tentativePlan.diff,
                        execution,
                        nextCommitted: tentativePlan.nextCommitted,
                        partial: false,
                        remapForEditor: (editorSource: string) => {
                            const editorTree = buildPatchDocumentTree(
                                parseShoreline(editorSource, {
                                    cache: false,
                                    recover: true,
                                }),
                            );
                            remapPartialLocations(
                                execution,
                                tentativePlan.orderedCommitted,
                                editorTree,
                                { ranges: treeRanges, sourceText: source },
                            );
                        },
                        slotErrors: [],
                        slotStatuses: tentativePlan.slotStatuses,
                        status: 'ok',
                        tree,
                    };
                }
                // Attribute Rust validation errors to their newly updated slots.
                const attributed = attributeValidationErrors(
                    validationErrors,
                    tentativePlan,
                    tree,
                    execution.patch.slots,
                );
                if (attributed.size > 0) {
                    for (const [slotId, msg] of attributed) {
                        runtimeErrors.set(slotId, msg);
                    }
                } else {
                    // Unattributable graph error: refuse cleanly without corrupting registry.
                    return {
                        diagnostics: allStaticDiagnostics,
                        diff: tentativePlan.diff,
                        slotErrors: validationErrors.map((e) => ({
                            message: `${e.field}: ${e.message}`,
                            name: null,
                            slotId: e.moduleId ?? 'patch',
                        })),
                        slotStatuses: tentativePlan.slotStatuses,
                        status: 'refused',
                        tree,
                    };
                }
            }
        } catch (err) {
            // Top-level exception outside `__sl_slot` (e.g. timeout, track global
            // name collision, or post-script assembly error on the fast path).
            const plan = registry.planMerge(
                tree,
                runtimeErrors,
                options.targetSlotIds,
            );
            return {
                diagnostics: allStaticDiagnostics,
                diff: plan.diff,
                slotErrors: [
                    ...collectSlotErrors(plan.slotStatuses),
                    {
                        message: formatSlotError(err),
                        name: null,
                        slotId: 'patch',
                    },
                ],
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }
    }

    // 2. Partial / error-isolated path: merge valid slots with retained
    // last-good snapshots in `registry`, assemble the canonical committed
    // `.sl2` program, compile + execute cleanly, and verify with `validatePatch`.
    const maxAttempts = Math.max(1, runtimeSlots.length + 1);
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const plan = registry.planMerge(
            tree,
            runtimeErrors,
            options.targetSlotIds,
        );

        if (plan.orderedCommitted.length === 0 && !plan.isComplete) {
            return {
                diagnostics: allStaticDiagnostics,
                diff: plan.diff,
                slotErrors: collectSlotErrors(plan.slotStatuses),
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }

        const committedSource = assembleCommittedSource(plan.orderedCommitted);
        const committedParsed = parseShoreline(committedSource, {
            cache: false,
            recover: true,
        });
        const committedTree = buildPatchDocumentTree(committedParsed);
        const committedLowered = lowerSlotsForRuntime(committedTree);
        const committedRunTable = buildRunTable(committedParsed, schemas);
        const assembledRanges = buildAssembledSlotRanges(plan.orderedCommitted);
        const committedToOriginalId = new Map<string, string>();
        for (const cs of committedTree.slots) {
            const origId = slotIdAtOffset(assembledRanges, cs.span.start);
            if (origId) {
                committedToOriginalId.set(cs.id, origId);
            }
        }
        const emitted = await transpiler.transpile(committedLowered.code);
        if (emitted.status === 'unavailable') {
            return emitted;
        }
        if (emitted.status === 'refused') {
            return {
                diagnostics: [...allStaticDiagnostics, ...emitted.diagnostics],
                diff: plan.diff,
                slotErrors: collectSlotErrors(plan.slotStatuses),
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }

        const compiledCommitted: CompiledPatch = {
            dialect: 'sl',
            jsCode: emitted.jsCode,
            loweredCode: committedLowered.code,
            runTable: committedRunTable,
            segments: committedLowered.segments,
            source: committedSource,
            sourceMapText: emitted.sourceMapText,
            trackCallSpans: committedLowered.trackCallSpans,
        };

        const step2Failed = new Set<string>();
        const step2Errors = new Map<string, string>();
        let execution: DSLExecutionResult;
        try {
            execution = executePatchScript(compiledCommitted, schemas, {
                ...options,
                skipFinalize: () => step2Failed.size > 0,
                slotRunner: (slotId, _kind, hardDeps, fn) => {
                    if (hardDeps.some((dep) => step2Failed.has(dep))) {
                        step2Failed.add(slotId);
                        return;
                    }
                    try {
                        fn();
                    } catch (err) {
                        step2Failed.add(slotId);
                        const origId =
                            committedToOriginalId.get(slotId) ?? slotId;
                        step2Errors.set(origId, formatSlotError(err));
                    }
                },
            });
        } catch (err) {
            // If a newly added/updated slot caused a post-script assembly error
            // (e.g. bus feedback or unresolved track tap), refuse safely.
            return {
                diagnostics: allStaticDiagnostics,
                diff: plan.diff,
                slotErrors: [
                    ...collectSlotErrors(plan.slotStatuses),
                    {
                        message: formatSlotError(err),
                        name: null,
                        slotId: 'patch',
                    },
                ],
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }

        if (step2Errors.size > 0) {
            let addedNewError = false;
            for (const [slotId, msg] of step2Errors) {
                if (!runtimeErrors.has(slotId)) {
                    runtimeErrors.set(slotId, msg);
                    addedNewError = true;
                }
            }
            if (addedNewError) {
                continue;
            }
            return {
                diagnostics: allStaticDiagnostics,
                diff: plan.diff,
                slotErrors: [
                    ...collectSlotErrors(plan.slotStatuses),
                    ...[...step2Errors.entries()].map(([slotId, message]) => ({
                        message,
                        name: tree.byId.get(slotId)?.name ?? null,
                        slotId,
                    })),
                ],
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }

        attachPatchSlots(execution, plan.orderedCommitted);

        const validationErrors = options.validatePatch
            ? options.validatePatch(execution.patch)
            : [];
        if (validationErrors.length === 0) {
            const locationTree =
                options.editorSource !== undefined &&
                options.editorSource !== source
                    ? buildPatchDocumentTree(
                          parseShoreline(options.editorSource, {
                              cache: false,
                              recover: true,
                          }),
                      )
                    : tree;
            remapPartialLocations(
                execution,
                plan.orderedCommitted,
                locationTree,
            );
            if (options.autoCommit !== false) {
                registry.commit(plan.nextCommitted);
            }
            return {
                diagnostics: allStaticDiagnostics,
                diff: plan.diff,
                execution,
                nextCommitted: plan.nextCommitted,
                partial: !plan.isComplete,
                remapForEditor: (editorSource: string) => {
                    const editorTree = buildPatchDocumentTree(
                        parseShoreline(editorSource, {
                            cache: false,
                            recover: true,
                        }),
                    );
                    remapPartialLocations(
                        execution,
                        plan.orderedCommitted,
                        editorTree,
                    );
                },
                slotErrors: collectSlotErrors(plan.slotStatuses),
                slotStatuses: plan.slotStatuses,
                status: 'ok',
                tree,
            };
        }

        const attributed = attributeValidationErrors(
            validationErrors,
            plan,
            tree,
            execution.patch.slots,
        );
        if (attributed.size === 0) {
            return {
                diagnostics: allStaticDiagnostics,
                diff: plan.diff,
                slotErrors: [
                    ...collectSlotErrors(plan.slotStatuses),
                    ...validationErrors.map((e) => ({
                        message: `${e.field}: ${e.message}`,
                        name: null,
                        slotId: e.moduleId ?? 'patch',
                    })),
                ],
                slotStatuses: plan.slotStatuses,
                status: 'refused',
                tree,
            };
        }
        for (const [slotId, msg] of attributed) {
            runtimeErrors.set(slotId, msg);
        }
    }

    // Should not be reachable, but keeps return exhaustive.
    const fallbackPlan = registry.planMerge(
        tree,
        runtimeErrors,
        options.targetSlotIds,
    );
    return {
        diagnostics: allStaticDiagnostics,
        diff: fallbackPlan.diff,
        slotErrors: collectSlotErrors(fallbackPlan.slotStatuses),
        slotStatuses: fallbackPlan.slotStatuses,
        status: 'refused',
        tree,
    };
}
