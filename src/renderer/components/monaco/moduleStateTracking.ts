/**
 * Highlights the steps the playing patch's patterns are on.
 *
 * A run says where the literals its patterns come from were in the editor's
 * text (`StepLocations`). The engine says, on every poll, which steps play, as
 * offsets into the text a literal gives. A step's place is worked out once, by
 * carrying the run's place over whatever has changed in the text since, and is
 * then a model decoration, which follows every later edit. A step whose text
 * is not what plays, or was deleted, has no highlight.
 */

import type { editor, IRange } from 'monaco-editor';
import {
    offsetAfter,
    type SourceEdit,
    type SourceSpan,
    tokenEdits,
} from '@shoreline/lang';
import type { StepLocations } from '../../../shared/ipcTypes';
import { createModelRanges, type ModelRanges } from '../../app/modelAnchors';
import { spanLocator } from './interpolationMapping';
import { rangeOfSpan } from './positions';

/** The steps of one pattern source, as the engine reports them. */
interface ParamSpanInfo {
    /** The steps that play, as offsets into `source`. */
    spans: [number, number][];
    /** The text the pattern was made from. */
    source: string;
    /** Every step of the pattern. */
    all_spans?: [number, number][];
}

interface ModuleStateWithSpans {
    param_spans?: Record<string, ParamSpanInfo>;
}

/** The anchors of one pattern source's steps. */
interface StepAnchors {
    /** The text the anchors are for. */
    source: string;
    /** One range per step. */
    ranges: ModelRanges;
    /** The range each step has, by its start and end. */
    indexOfSpan: Map<string, number>;
}

const spanId = ([start, end]: [number, number]) => `${start}:${end}`;

/**
 * Finds where each step of a pattern that plays `played` is in `model`, or
 * null for one that is not there. `literal` is the pattern's literal in the
 * text of `locations`, and `edits` turn that text into the model's.
 */
function stepRangeFinder(
    model: editor.ITextModel,
    edits: readonly SourceEdit[],
    { interpolations, source }: StepLocations,
    literal: SourceSpan,
    played: string,
) {
    const locate = spanLocator(
        literal,
        played,
        interpolations[`${literal.start}:${literal.end}`] ?? [],
        ({ end, start }) => source.slice(start, end),
    );
    return ([start, end]: [number, number]) => {
        const place = locate(start, end);
        if (
            !place ||
            place.end <= place.start ||
            source.slice(place.start, place.end) !== played.slice(start, end)
        ) {
            return null;
        }
        const from = offsetAfter(edits, place.start);
        const last = offsetAfter(edits, place.end - 1);
        return from === null || last === null
            ? null
            : rangeOfSpan(model, { end: last + 1, start: from });
    };
}

/** The anchors of the steps of a playing patch in one model. */
class PatchStepAnchors {
    private readonly byParam = new Map<string, StepAnchors>();
    /** What turns the text of `locations` into the model's at `version`. */
    private since: { edits: SourceEdit[]; version: number } | null = null;

    constructor(
        readonly model: editor.ITextModel,
        private readonly locations: StepLocations,
    ) {}

    /** Where the steps that play in `param` of module `moduleId` are. */
    playing(moduleId: string, param: string, state: ParamSpanInfo) {
        const literal = this.locations.literals[moduleId]?.[param];
        if (!literal) {
            return [];
        }
        const key = `${moduleId}\0${param}`;
        let anchors = this.byParam.get(key);
        // The engine reports the patch before or after this one for a moment
        // around the swap.
        if (anchors?.source !== state.source) {
            anchors?.ranges.clear();
            const steps = state.all_spans ?? [];
            anchors = {
                indexOfSpan: new Map(steps.map((s, i) => [spanId(s), i])),
                ranges: createModelRanges(
                    this.model,
                    steps.map(
                        stepRangeFinder(
                            this.model,
                            this.editsSince(),
                            this.locations,
                            literal,
                            state.source,
                        ),
                    ),
                ),
                source: state.source,
            };
            this.byParam.set(key, anchors);
        }
        const { indexOfSpan, ranges } = anchors;
        return state.spans.flatMap((span) => {
            const range = ranges.getRange(indexOfSpan.get(spanId(span)) ?? -1);
            return range && !range.isEmpty()
                ? [this.stepWithin(range, state.source.slice(...span))]
                : [];
        });
    }

    /**
     * The part of `range` that reads `step`, when it starts with it. A format
     * that changes a pattern's quotes leaves the last step's range over the
     * closing one.
     */
    private stepWithin(range: IRange, step: string): IRange {
        const { model } = this;
        const text = model.getValueInRange(range);
        if (text.length <= step.length || !text.startsWith(step)) {
            return range;
        }
        const start = model.getOffsetAt({
            column: range.startColumn,
            lineNumber: range.startLineNumber,
        });
        return rangeOfSpan(model, { end: start + step.length, start });
    }

    private editsSince(): SourceEdit[] {
        const version = this.model.getVersionId();
        if (this.since?.version !== version) {
            const edits = tokenEdits(
                this.locations.source,
                this.model.getValue(),
            );
            this.since = { edits, version };
        }
        return this.since.edits;
    }

    clear(): void {
        for (const { ranges } of this.byParam.values()) {
            ranges.clear();
        }
        this.byParam.clear();
    }
}

interface ModuleStatePollingParams {
    /**
     * The model of the buffer whose patch is playing, read on each poll; null
     * while it has none. Highlights go on this model whether or not an editor
     * shows it.
     */
    getModel: () => editor.ITextModel | null;
    getModuleStates: () => Promise<Record<string, unknown>>;
    /** Where the playing patch's steps are written. */
    stepLocations: StepLocations;
    /** CSS class for active spans (default: 'active-seq-step') */
    activeClassName?: string;
    /** Polling interval in ms (default: 50) */
    pollInterval?: number;
}

/**
 * Highlights the playing patch's steps until the returned function is called,
 * which takes the highlights and anchors with it.
 */
export function startModuleStatePolling({
    getModel,
    getModuleStates,
    stepLocations,
    activeClassName = 'active-seq-step',
    pollInterval = 50,
}: ModuleStatePollingParams): () => void {
    let shown: { anchors: PatchStepAnchors; ids: string[] } | null = null;
    // A poll in flight when the patch leaves must not draw afterwards.
    let stopped = false;
    const clearShown = () => {
        if (shown !== null) {
            const { anchors, ids } = shown;
            anchors.clear();
            if (!anchors.model.isDisposed()) {
                anchors.model.deltaDecorations(ids, []);
            }
        }
        shown = null;
    };

    const poll = async () => {
        try {
            const states = await getModuleStates();
            if (stopped) {
                return;
            }
            const model = getModel();
            if (shown?.anchors.model !== model) {
                clearShown();
            }
            if (!model || model.isDisposed()) {
                return;
            }
            shown ??= {
                anchors: new PatchStepAnchors(model, stepLocations),
                ids: [],
            };
            const { anchors } = shown;
            // Every pattern is anchored on the first poll, one that is silent
            // yet too, so that they all follow the user's edits from then on.
            const playing = Object.entries(states).flatMap(([id, state]) =>
                Object.entries(
                    (state as ModuleStateWithSpans | null)?.param_spans ?? {},
                ).flatMap(([param, info]) => anchors.playing(id, param, info)),
            );
            shown.ids = model.deltaDecorations(
                shown.ids,
                playing.map((range) => ({
                    options: { className: activeClassName, isWholeLine: false },
                    range,
                })),
            );
        } catch {
            // Ignore polling errors
        }
    };
    void poll();
    const interval = setInterval(poll, pollInterval);

    return () => {
        stopped = true;
        clearInterval(interval);
        clearShown();
    };
}
