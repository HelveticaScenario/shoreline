/**
 * Generic Module State Tracking
 *
 * A unified system for tracking module state and creating Monaco decorations
 * based on argument spans and internal source spans. Works for any module
 * with `#[args]` and optional `param_spans` in its state.
 *
 * Key concepts:
 * - `argument_spans`: Document offsets for each positional argument (from the static analysis of the patch source)
 * - `param_spans`: Map of param name -> { spans, source } for internal highlighting
 * - Combining them: document_offset = argument_spans[paramName].start + param_spans[paramName].spans[i]
 *
 * For template literals with interpolations, the system maps evaluated positions
 * back to source positions so highlighting works correctly.
 *
 * IMPORTANT: This system uses Monaco's tracked decorations with stickiness so that
 * decorations automatically move when the user types. Tracked decorations are
 * created for every span on the first poll after a patch evaluates — while
 * `argument_spans` (evaluation-time document offsets) still match the document,
 * before any edit can shift it. The decorations are owned by the model (not an
 * editor) and the cache is keyed by model, so anchors survive polling restarts,
 * tab switches, and editor recreation. During polling,
 * model.getDecorationRange() supplies the current (tracked) positions.
 * This applies to both interpolated and non-interpolated spans.
 */

import type { editor } from 'monaco-editor';
import { isSameSpan, type SourceSpan } from '@shoreline/lang';
import {
    createModelRanges,
    type ModelRanges,
    Stickiness,
} from '../../app/modelAnchors';
import type { DSLExecuteResult } from '../../../shared/ipcTypes';
import { spanLocator } from './interpolationMapping';
import { rangeOfSpan } from './positions';

let interpolationResolutions: DSLExecuteResult['interpolationResolutions'];

/** Say which values the templates of the patch on screen hold. */
export function setInterpolationResolutions(
    resolutions: DSLExecuteResult['interpolationResolutions'],
): void {
    interpolationResolutions = resolutions;
}

/**
 * Argument spans as they come from module state (document offsets)
 */
type ArgumentSpans = Record<string, SourceSpan>;

/**
 * Internal span info for a single parameter
 */
interface ParamSpanInfo {
    /** Currently active spans within this argument (offsets relative to argument content) */
    spans: [number, number][];
    /** The evaluated source string (for interpolation mapping) */
    source: string;
    /** All leaf spans in the pattern (for creating tracked decorations at patch time).
     * This is computed once when the pattern is parsed and doesn't change during playback.
     */
    all_spans?: [number, number][];
}

/**
 * Map of parameter name to its span info
 */
type ParamSpans = Record<string, ParamSpanInfo>;

/**
 * Generic module state structure
 */
interface ModuleStateWithSpans {
    /** Spans for positional arguments (document offsets) */
    argument_spans?: ArgumentSpans;
    /** Map of param name -> { spans, source, all_spans } for internal highlighting */
    param_spans?: ParamSpans;
    /** Any other state fields */
    [key: string]: unknown;
}

/** What one parameter's highlights are drawn from. */
interface ParamCache {
    argumentSpan: SourceSpan;
    /**
     * The evaluated source the anchors are for. A same-width edit of a step
     * (`1` to `7`) leaves the argument span and the leaf offsets as they were,
     * yet can empty that step's tracked range, so only the source tells that
     * the anchors need building again.
     */
    source: string;
    /** One range per entry of `all_spans`, following the user's edits. */
    anchors?: ModelRanges;
    /**
     * The argument's literal, following the user's edits. A source that
     * changes while the argument span stays (a grid writing a `$grid`'s
     * steps) is anchored from where the literal is now.
     */
    literal: ModelRanges;
    /**
     * The source changed under the same argument span. The engine can take
     * such a source before the editor writes it, so its anchors wait until
     * the literal holds it.
     */
    sourceChanged: boolean;
    /** The entry of `all_spans` each span is, by its start and end. */
    indexOfSpan: Map<string, number>;
}

const spanId = ([start, end]: [number, number]) => `${start}:${end}`;

function spanOfRange(
    model: editor.ITextModel,
    range: ReturnType<ModelRanges['getRange']>,
): SourceSpan | null {
    return range
        ? {
              end: model.getOffsetAt(range.getEndPosition()),
              start: model.getOffsetAt(range.getStartPosition()),
          }
        : null;
}

/** Whether the quoted `literal` reads as `source`, but for the spaces the
 *  editor indents its lines with. One with interpolations or escapes can't
 *  be compared, so it counts as holding it. */
function literalHolds(literal: string, source: string): boolean {
    const content = literal.slice(1, -1);
    return (
        /\\|\$\{/.test(content) ||
        content === source ||
        indentedOffsets(content, source) !== null
    );
}

/**
 * Each offset of `source` in `content`, which holds it with more spaces
 * where `source` has some (a grid's steps, indented under their call by the
 * editor); null when it doesn't.
 */
function indentedOffsets(content: string, source: string): number[] | null {
    const offsets: number[] = [];
    let j = 0;
    for (let i = 0; i < source.length; i++) {
        while (
            j < content.length &&
            content[j] !== source[i] &&
            /\s/.test(content[j]) &&
            /\s/.test(source[i - 1] ?? source[i])
        ) {
            j++;
        }
        if (content[j] !== source[i]) {
            return null;
        }
        offsets.push(j++);
    }
    while (j < content.length && /\s/.test(content[j])) {
        j++;
    }
    if (j !== content.length) {
        return null;
    }
    offsets.push(j);
    return offsets;
}

/**
 * Cache for a module (maps param name -> ParamCache)
 */
type ModuleCache = Map<string, ParamCache>;

/**
 * Cache for all modules
 */
type GlobalCache = Map<string, ModuleCache>;

/**
 * Per-model caches. Keyed by model so tracked anchor state survives polling
 * restarts and editor recreation; anchoring only happens while the cached
 * span data still matches the document, never re-derived from stale
 * evaluation-time offsets after edits.
 */
const modelCaches = new WeakMap<editor.ITextModel, GlobalCache>();

/**
 * Parameters for starting module state polling
 */
interface ModuleStatePollingParams {
    /**
     * The model of the buffer whose patch is running, read on each poll; null
     * while it has none. Highlights go on this model whether or not an editor
     * shows it.
     */
    getModel: () => editor.ITextModel | null;
    getModuleStates: () => Promise<Record<string, unknown>>;
    /** CSS class for active spans (default: 'active-seq-step') */
    activeClassName?: string;
    /** Polling interval in ms (default: 50) */
    pollInterval?: number;
}

/**
 * Start polling for module states and create decorations.
 *
 * This is a fully generic system that works with any module that has:
 * - `argument_spans`: Document offsets for positional arguments
 * - `param_spans`: Map of param name -> { spans, source }
 *
 * For each param with spans, it finds the corresponding argument_span,
 * handles interpolation mapping if needed, and creates Monaco decorations.
 *
 * The anchors are made once, when the spans are first seen, and follow the
 * user's edits from then on.
 */
export function startModuleStatePolling({
    getModel,
    getModuleStates,
    activeClassName = 'active-seq-step',
    pollInterval = 50,
}: ModuleStatePollingParams): () => void {
    // This session's highlights, on the model they were drawn on.
    let active: { model: editor.ITextModel; ids: string[] } | null = null;
    // A poll in flight when the session stops must not draw afterwards.
    let stopped = false;
    const clearActive = () => {
        if (active !== null && !active.model.isDisposed()) {
            active.model.deltaDecorations(active.ids, []);
        }
        active = null;
    };

    const interval = setInterval(async () => {
        try {
            const states = await getModuleStates();
            if (stopped) {
                return;
            }
            const newDecorations: editor.IModelDeltaDecoration[] = [];
            const model = getModel();
            if (active !== null && active.model !== model) {
                clearActive();
            }
            if (!model || model.isDisposed()) {
                return;
            }

            // Reuse the model's cache: its tracked decorations are live in
            // the model and already follow edits, whereas rebuilding from
            // argument_spans would resolve evaluation-time offsets against a
            // possibly-edited document.
            let globalCache = modelCaches.get(model);
            if (!globalCache) {
                globalCache = new Map();
                modelCaches.set(model, globalCache);
            }

            const textIn = (span: SourceSpan) =>
                model.getValueInRange(rangeOfSpan(model, span));

            // Clean up cache entries for modules that no longer exist in the patch.
            // Without this, tracked decorations from removed modules would linger.
            for (const [cachedModuleId, moduleCache] of globalCache) {
                if (!(cachedModuleId in states)) {
                    for (const paramCache of moduleCache.values()) {
                        paramCache.anchors?.clear();
                        paramCache.literal.clear();
                    }
                    globalCache.delete(cachedModuleId);
                }
            }

            for (const [moduleId, state] of Object.entries(states)) {
                const typedState = state as ModuleStateWithSpans;

                // Need both argument_spans and param_spans
                const argumentSpans = typedState.argument_spans;
                const paramSpans = typedState.param_spans;

                if (!argumentSpans || !paramSpans) {
                    continue;
                }

                // Get or create module cache
                let moduleCache = globalCache.get(moduleId);
                if (!moduleCache) {
                    moduleCache = new Map();
                    globalCache.set(moduleId, moduleCache);
                }

                // Process each param that has spans
                for (const [paramName, paramInfo] of Object.entries(
                    paramSpans,
                )) {
                    const { all_spans: allSpans, source, spans } = paramInfo;
                    const argumentSpan = argumentSpans[paramName];
                    if (!argumentSpan) {
                        continue;
                    }

                    let paramCache: ParamCache | undefined =
                        moduleCache.get(paramName);
                    if (
                        !paramCache ||
                        !isSameSpan(paramCache.argumentSpan, argumentSpan) ||
                        paramCache.source !== source
                    ) {
                        paramCache?.anchors?.clear();
                        const kept =
                            paramCache &&
                            isSameSpan(paramCache.argumentSpan, argumentSpan)
                                ? paramCache.literal
                                : undefined;
                        if (!kept) {
                            paramCache?.literal?.clear();
                        }
                        paramCache = {
                            argumentSpan,
                            indexOfSpan: new Map(),
                            literal:
                                kept ??
                                createModelRanges(
                                    model,
                                    [rangeOfSpan(model, argumentSpan)],
                                    Stickiness.GrowsOnlyAfter,
                                ),
                            sourceChanged: kept !== undefined,
                            source,
                        };
                        moduleCache.set(paramName, paramCache);
                    }

                    // A param with no currently active spans (an arrange
                    // section that has not started playing) is anchored too:
                    // the offsets match the document only until it is edited.
                    const literalSpan = spanOfRange(
                        model,
                        paramCache.literal.getRange(0),
                    );
                    if (
                        !paramCache.anchors &&
                        allSpans?.length &&
                        (!paramCache.sourceChanged ||
                            (literalSpan !== null &&
                                literalHolds(textIn(literalSpan), source)))
                    ) {
                        const within = literalSpan ?? argumentSpan;
                        const indented = indentedOffsets(
                            textIn(within).slice(1, -1),
                            source,
                        );
                        const locate = indented
                            ? (start: number, end: number) => ({
                                  end: within.start + 1 + indented[end],
                                  start: within.start + 1 + indented[start],
                              })
                            : spanLocator(
                                  within,
                                  source,
                                  interpolationResolutions?.[
                                      `${argumentSpan.start}:${argumentSpan.end}`
                                  ] ?? [],
                                  textIn,
                              );
                        paramCache.anchors = createModelRanges(
                            model,
                            allSpans.map(([start, end]) => {
                                const place = locate(start, end);
                                return place && rangeOfSpan(model, place);
                            }),
                        );
                        paramCache.indexOfSpan = new Map(
                            allSpans.map((span, i) => [spanId(span), i]),
                        );
                    }

                    for (const span of spans ?? []) {
                        const index = paramCache.indexOfSpan.get(spanId(span));
                        const range =
                            index === undefined
                                ? null
                                : paramCache.anchors?.getRange(index);
                        if (range && !range.isEmpty()) {
                            newDecorations.push({
                                options: {
                                    className: activeClassName,
                                    isWholeLine: false,
                                },
                                range,
                            });
                        }
                    }
                }
            }

            // Update active decorations (the visual highlighting)
            active = {
                ids: model.deltaDecorations(active?.ids ?? [], newDecorations),
                model,
            };
        } catch {
            // Ignore polling errors
        }
    }, pollInterval);

    // Tracked anchor decorations are owned by the model and cached per model,
    // so a later session reuses their live (edit-tracked) ranges;
    // evaluation-time offsets are stale after any edit.
    return () => {
        stopped = true;
        clearInterval(interval);
        clearActive();
    };
}
