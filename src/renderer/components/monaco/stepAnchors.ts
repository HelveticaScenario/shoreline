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
import { isSameSpan, overlaps, type SourceSpan } from '@shoreline/lang';
import type { StepLocations } from '../../../shared/ipcTypes';
import { createModelRanges, type ModelRanges } from '../../app/modelAnchors';
import { spanLocator } from './interpolationMapping';
import { rangeOfSpan } from './positions';
import {
    anyQuotes,
    carryByText,
    carryLost,
    carryTracked,
    isEditWithinStatement,
    type KnownPlace,
    PatchText,
} from './statementCarry';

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
interface WrittenStep {
    text: string;
    /** Whether a character that could be part of it touched it. */
    touchesBefore: boolean;
    touchesAfter: boolean;
}

type Places = readonly (SourceSpan | null)[];

/** A text and where each step is in it. */
interface PlacedText {
    text: PatchText;
    places: Places;
}

/** The anchors of one pattern source's steps. */
interface StepAnchors {
    /** The text the anchors are for. */
    source: string;
    /** Null for a step with no place in the text that ran. */
    steps: readonly (WrittenStep | null)[];
    /** Which step each span is. */
    indexOfSpan: Map<string, number>;
    ranges: ModelRanges;
    /** The model's text when it was last read, and where each step is in it. */
    now: PlacedText & {
        /**
         * Where each step's range is: its place, or, for one that has none,
         * where it was lost. Null once that is not known either.
         */
        spans: Places;
    };
    version: number;
    /** The last text in which every step had a place. */
    whole: PlacedText;
    /** The last text before a step lost its place, or null when none has. */
    beforeLoss: PlacedText | null;
}

const spanId = ([start, end]: [number, number]) => `${start}:${end}`;

/** Characters that become part of the step they are written against. */
const JOINS_BEFORE = /[\w#^%.}-]/;
const JOINS_AFTER = /[\w#^%.$-]/;

/** `text` as a formatter may leave it: any quotes, any spaces in a value. */
const sameHoweverFormatted = (text: string) =>
    anyQuotes(text).replace(/\$\{[^]*\}/, (value) => value.replace(/\s/g, ''));

const touches = (a: SourceSpan, b: SourceSpan | null) =>
    b !== null && a.start <= b.end && b.start <= a.end;

/** Whether every step that can have a place has one. */
const isWhole = (steps: StepAnchors['steps'], places: Places) =>
    steps.every((step, i) => !step || places[i]);

/** The anchors of the steps of a playing patch in one model. */
export class PatchStepAnchors {
    private readonly byParam = new Map<string, StepAnchors>();
    private readonly ran: PatchText;
    private live: { text: PatchText; version: number } | null = null;

    constructor(
        readonly model: editor.ITextModel,
        private readonly locations: StepLocations,
    ) {
        this.ran = new PatchText(locations.source);
    }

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
        const {
            indexOfSpan,
            now: { places },
        } = anchors;
        return state.spans.flatMap((span) => {
            const index = indexOfSpan.get(spanId(span));
            const place = index === undefined ? null : places[index];
            return place ? [rangeOfSpan(this.model, place)] : [];
        });
    }

    clear(): void {
        for (const { ranges } of this.byParam.values()) {
            ranges.clear();
        }
        this.byParam.clear();
    }

    /** The model's text at its current version. */
    private liveText(): PatchText {
        const version = this.model.getVersionId();
        if (this.live?.version !== version) {
            this.live = { text: new PatchText(this.model.getValue()), version };
        }
        return this.live.text;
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
        const written = spans.map(([start, end]) => locate(start, end));
        const steps = written.map(
            (place): WrittenStep | null =>
                place && {
                    text: textIn(place),
                    touchesAfter: JOINS_AFTER.test(source.charAt(place.end)),
                    touchesBefore: JOINS_BEFORE.test(
                        source.charAt(place.start - 1),
                    ),
                },
        );
        const carry = carryByText(this.ran, this.liveText());
        const places = written.map((place, i) =>
            this.reading(steps[i], place && carry(place)),
        );
        const now = { places, spans: places, text: this.liveText() };
        return {
            beforeLoss: null,
            indexOfSpan: new Map(spans.map((span, i) => [spanId(span), i])),
            now,
            ranges: this.rangesOver(places),
            source: state.source,
            steps,
            version: this.model.getVersionId(),
            whole: isWhole(steps, places)
                ? now
                : { places: written, text: this.ran },
        };
    }

    private rangesOver(places: Places): ModelRanges {
        return createModelRanges(
            this.model,
            places.map((place) => place && rangeOfSpan(this.model, place)),
        );
    }

    /** Bring the places up to date with the model's edits. */
    private follow(anchors: StepAnchors): void {
        const { now: last, ranges, steps } = anchors;
        const text = this.liveText();
        anchors.version = this.model.getVersionId();
        const tracked = steps.map((_, i) => this.spanOf(ranges.getRange(i)));
        const followed = tracked.flatMap((after, i) => {
            const before = last.spans[i];
            return after && before
                ? [{ after: after.start, before: before.start }]
                : [];
        });
        const isInStatement = isEditWithinStatement(last.text, text, followed);
        const kept = isInStatement
            ? steps.map((step, i) => this.reading(step, tracked[i]))
            : null;
        const moved = kept
            ? { places: kept, spans: tracked }
            : this.moved(anchors, tracked, followed);
        const { spans } = moved;
        let { places } = moved;
        if (last.places.some((place, i) => place && !places[i])) {
            anchors.beforeLoss = last;
        }
        // Text put back, by an undo or by hand, is outside the range that was
        // over it.
        for (const from of [anchors.beforeLoss, anchors.whole]) {
            if (from && !isWhole(steps, places)) {
                places = this.withRestored(steps, { places, spans }, from);
            }
        }
        anchors.now = {
            places,
            spans: places.map((place, i) => place ?? spans[i]),
            text,
        };
        if (places !== kept) {
            ranges.clear();
            anchors.ranges = this.rangesOver(anchors.now.spans);
        }
        if (isWhole(steps, places)) {
            anchors.whole = anchors.now;
            anchors.beforeLoss = null;
        }
    }

    /**
     * Where each step and its range are after an edit that may have moved,
     * added or removed statements. In one that reads the same each is where it
     * was. In any other it must be where the editor moved it too.
     */
    private moved(
        { now: last, steps }: StepAnchors,
        tracked: Places,
        followed: readonly KnownPlace[],
    ): { places: Places; spans: Places } {
        const carry = carryTracked(last.text, this.liveText(), followed);
        const spans = last.spans.map((span, i): SourceSpan | null => {
            // A range with nothing left in it is carried by what follows it.
            const isEmpty = span?.start === span?.end;
            const carried =
                span && carry(isEmpty ? { ...span, end: span.end + 1 } : span);
            if (
                !carried ||
                !(carried.isInSameText || carried.start === tracked[i]?.start)
            ) {
                return null;
            }
            const { end, start } = carried;
            return { end: isEmpty ? start : end, start };
        });
        return {
            places: steps.map((step, i) =>
                last.places[i] ? this.reading(step, spans[i]) : null,
            ),
            spans,
        };
    }

    /**
     * The places, with each step that has none given the one it has when
     * carried from `base`, unless another step is there. In a statement that
     * reads differently that must be where it was lost, since a step that
     * reads the same may have been written elsewhere.
     */
    private withRestored(
        steps: StepAnchors['steps'],
        { places, spans }: { places: Places; spans: Places },
        base: PlacedText,
    ): Places {
        const known = places.flatMap((place, i) => {
            const before = base.places[i];
            return place && before
                ? [{ after: place.start, before: before.start }]
                : [];
        });
        const carry = carryLost(base.text, this.liveText(), known);
        const restored = [...places];
        for (const [i, step] of steps.entries()) {
            const before = base.places[i];
            if (restored[i] || !before) {
                continue;
            }
            const carried = carry(before);
            const lostAt = spans[i];
            if (
                !carried?.isInSameText &&
                !(lostAt && touches(lostAt, carried))
            ) {
                continue;
            }
            const place = this.reading(step, carried);
            // A value used twice in a pattern gives two steps one place.
            const isFree =
                place &&
                restored.every((other, j) => {
                    const otherBefore = base.places[j];
                    return (
                        !other ||
                        !overlaps(place, other) ||
                        (otherBefore !== null &&
                            isSameSpan(before, otherBefore))
                    );
                });
            if (isFree) {
                restored[i] = place;
            }
        }
        return restored;
    }

    private spanOf(range: IRange | null): SourceSpan | null {
        return (
            range && {
                end: this.model.getOffsetAt({
                    column: range.endColumn,
                    lineNumber: range.endLineNumber,
                }),
                start: this.model.getOffsetAt({
                    column: range.startColumn,
                    lineNumber: range.startLineNumber,
                }),
            }
        );
    }

    /** The part of `span` that reads as `step`, or null when none does. */
    private reading(
        step: WrittenStep | null,
        span: SourceSpan | null,
    ): SourceSpan | null {
        if (!step || !span) {
            return null;
        }
        const { text: live } = this.liveText();
        const { start } = span;
        const wanted = sameHoweverFormatted(step.text);
        // A format that changes a pattern's quotes leaves the last step's
        // range over the closing one.
        const end = [span.end, span.end - 1].find(
            (to) => sameHoweverFormatted(live.slice(start, to)) === wanted,
        );
        return end === undefined ||
            (!step.touchesBefore &&
                JOINS_BEFORE.test(live.charAt(start - 1))) ||
            (!step.touchesAfter && JOINS_AFTER.test(live.charAt(end)))
            ? null
            : { end, start };
    }
}
