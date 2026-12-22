/**
 * Where the steps of a playing patch are in the code.
 *
 * A run says where the literals its patterns come from are in the text that
 * ran (`StepLocations`). A step's place is carried from that text onto the
 * model's, and is then a model decoration, which follows every later edit. A
 * step that no longer reads as it did when it ran has no place until it does
 * again.
 */

import type { editor, IRange } from 'monaco-editor';
import {
    buildPatchDocumentTree,
    offsetAfter,
    parseShoreline,
    type SourceEdit,
    type SourceSpan,
    tokenEdits,
} from '@shoreline/lang';
import type { StepLocations } from '../../../shared/ipcTypes';
import { createModelRanges, type ModelRanges } from '../../app/modelAnchors';
import { spanLocator } from './interpolationMapping';
import { rangeOfSpan } from './positions';

/** The steps of one pattern source, as the engine reports them. */
export interface PlayingSteps {
    /** The steps that play, as offsets into `source`. */
    spans: [number, number][];
    /** The text the pattern was made from. */
    source: string;
    /** Every step of the pattern. */
    all_spans?: [number, number][];
}

/** How a step was written in the text that ran. */
interface WrittenStep extends SourceSpan {
    literal: SourceSpan;
    text: string;
    /** Whether a character that could be part of it touched it. */
    touchesBefore: boolean;
    touchesAfter: boolean;
}

/** The anchors of one pattern source's steps. */
interface StepAnchors {
    /** The text the anchors are for. */
    source: string;
    steps: (WrittenStep | null)[];
    /** Which step each span is. */
    indexOfSpan: Map<string, number>;
    ranges: ModelRanges;
    /** Where each step is in the model at `version`. */
    places: (IRange | null)[];
    version: number;
}

const spanId = ([start, end]: [number, number]) => `${start}:${end}`;

const STEP_CHARACTER = /[\w#^%.-]/;

const touches = (text: string, offset: number) =>
    STEP_CHARACTER.test(text.charAt(offset));

/** `text` as a formatter may leave it: any quotes, any spaces in a value. */
const sameHoweverFormatted = (text: string) =>
    anyQuotes(text).replace(/\$\{[^]*\}/, (value) => value.replace(/\s/g, ''));

const anyQuotes = (text: string) => text.replace(/["`]/g, "'");

/**
 * Where offsets of `source` are in `live`, or null for one whose text or
 * whole statement is gone. Statements are matched by what they declare, so
 * one that moves keeps its places, and never takes those of another.
 */
function carrier(
    source: string,
    live: string,
): (offset: number) => number | null {
    const { slots } = buildPatchDocumentTree(parseShoreline(source));
    const { byId } = buildPatchDocumentTree(parseShoreline(live));
    const editsOf = new Map<string, SourceEdit[]>();
    return (offset) => {
        const slot = slots.find(
            ({ span }) => span.start <= offset && offset < span.end,
        );
        const now = slot && byId.get(slot.id);
        if (!now) {
            return null;
        }
        let edits = editsOf.get(slot.id);
        if (!edits) {
            edits = tokenEdits(
                anyQuotes(slot.sourceText),
                anyQuotes(now.sourceText),
            );
            editsOf.set(slot.id, edits);
        }
        const carried = offsetAfter(edits, offset - slot.span.start);
        return carried === null ? null : now.span.start + carried;
    };
}

/** The anchors of the steps of a playing patch in one model. */
export class PatchStepAnchors {
    private readonly byParam = new Map<string, StepAnchors>();
    private carriedTo: {
        carry: (offset: number) => number | null;
        version: number;
    } | null = null;

    constructor(
        readonly model: editor.ITextModel,
        private readonly locations: StepLocations,
    ) {}

    /** Where the steps that play in `param` of module `moduleId` are. */
    playing(moduleId: string, param: string, state: PlayingSteps): IRange[] {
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
            anchors = this.anchor(literal, state);
            this.byParam.set(key, anchors);
        } else if (anchors.version !== this.model.getVersionId()) {
            this.follow(anchors);
        }
        const { indexOfSpan, places } = anchors;
        return state.spans.flatMap((span) => {
            const index = indexOfSpan.get(spanId(span));
            const place = index === undefined ? null : places[index];
            return place ? [place] : [];
        });
    }

    clear(): void {
        for (const { ranges } of this.byParam.values()) {
            ranges.clear();
        }
        this.byParam.clear();
    }

    private anchor(literal: SourceSpan, state: PlayingSteps): StepAnchors {
        const { interpolations, source } = this.locations;
        const textIn = ({ end, start }: SourceSpan) => source.slice(start, end);
        const locate = spanLocator(
            literal,
            state.source,
            interpolations[`${literal.start}:${literal.end}`] ?? [],
            textIn,
        );
        const spans = state.all_spans ?? [];
        const steps = spans.map(([start, end]): WrittenStep | null => {
            const place = locate(start, end);
            return (
                place && {
                    ...place,
                    text: textIn(place),
                    touchesAfter: touches(source, place.end),
                    touchesBefore: touches(source, place.start - 1),
                }
            );
        });
        const places = steps.map((step) => this.carried(step));
        return {
            indexOfSpan: new Map(spans.map((span, i) => [spanId(span), i])),
            places,
            ranges: createModelRanges(this.model, places),
            source: state.source,
            steps,
            version: this.model.getVersionId(),
        };
    }

    /** Bring the places up to date with the model's edits. */
    private follow(anchors: StepAnchors): void {
        const { ranges, steps } = anchors;
        const count = (places: (IRange | null)[]) =>
            places.filter((place) => place !== null).length;
        anchors.version = this.model.getVersionId();
        anchors.places = steps.map((step, i) =>
            this.reading(step, ranges.getRange(i)),
        );
        if (count(anchors.places) === steps.filter(Boolean).length) {
            return;
        }
        // Text put back, by an undo or by hand, is outside the range that was
        // over it.
        const carried = steps.map((step) => this.carried(step));
        if (count(carried) > count(anchors.places)) {
            ranges.clear();
            anchors.places = carried;
            anchors.ranges = createModelRanges(this.model, carried);
        }
    }

    /** Where `step` is, found from its place in the text that ran. */
    private carried(step: WrittenStep | null): IRange | null {
        if (!step) {
            return null;
        }
        const version = this.model.getVersionId();
        if (this.carriedTo?.version !== version) {
            const carry = carrier(this.locations.source, this.model.getValue());
            this.carriedTo = { carry, version };
        }
        const { carry } = this.carriedTo;
        const { end, literal, start } = step;
        const from = carry(start);
        const last = carry(end - 1);
        // Without its literal's quotes, the same text is not a step.
        const isInLiteral =
            carry(literal.start) !== null && carry(literal.end - 1) !== null;
        return from === null || last === null || !isInLiteral
            ? null
            : this.reading(
                  step,
                  rangeOfSpan(this.model, { end: last + 1, start: from }),
              );
    }

    /** The part of `range` that reads as `step`, or null when none does. */
    private reading(
        step: WrittenStep | null,
        range: IRange | null,
    ): IRange | null {
        if (!step || !range) {
            return null;
        }
        const { model } = this;
        const text = model.getValueInRange(range);
        const wanted = sameHoweverFormatted(step.text);
        // A format that changes a pattern's quotes leaves the last step's
        // range over the closing one.
        const length = [text.length, text.length - 1].find(
            (n) => sameHoweverFormatted(text.slice(0, n)) === wanted,
        );
        if (length === undefined) {
            return null;
        }
        const start = model.getOffsetAt({
            column: range.startColumn,
            lineNumber: range.startLineNumber,
        });
        const end = start + length;
        const near = (offset: number) =>
            offset < 0
                ? ''
                : model.getValueInRange(
                      rangeOfSpan(model, { end: offset + 1, start: offset }),
                  );
        return (!step.touchesBefore && touches(near(start - 1), 0)) ||
            (!step.touchesAfter && touches(near(end), 0))
            ? null
            : rangeOfSpan(model, { end, start });
    }
}
