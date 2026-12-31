/**
 * How a panel control writes into the code it belongs to. One gesture, a
 * drag, a click or a key press, is one undo step, and a drag replaces only
 * the literals it moves.
 */
import type { editor, IRange, Range } from 'monaco-editor';
import {
    booleanLiteral,
    expressionOf,
    signedNumericLiteral,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import { writeFromControl } from './controlWrites';
import {
    createModelRanges,
    type ModelRanges,
    Stickiness,
} from './modelAnchors';
import { rangeOfSpan } from '../components/monaco/positions';
import { requestStatementFormat } from '../components/monaco/languageServer/formatStatement';
import {
    formatInBufferGesture,
    landBufferGesture,
    previewBufferGesture,
    stopBufferUndoCapturing,
} from '../session/sessionBufferHooks';

/** How long a gesture's end waits for its statement's formatting. */
const FORMAT_WAIT_MS = 300;

function isNumberOrBoolean(text: string): boolean {
    const literal = expressionOf(text);
    return (
        signedNumericLiteral(literal) !== null ||
        booleanLiteral(literal) !== null
    );
}

/** A literal's new value. */
export interface LiteralWrite {
    /** Which of the control's literals this is. */
    key: string;
    /** The new text, given the character the current one opens with. */
    text: (opening: string) => string;
}

/** The parts of an editor a gesture reads. */
type GestureEditor = Pick<editor.ICodeEditor, 'getModel' | 'getSelections'>;

interface TrackedLiteral {
    /** A digit typed at a literal's edge is part of the literal. */
    place: ModelRanges;
    text: string;
}

interface ModelEdit {
    range: IRange;
    text: string;
}

/** Format the statement at `offset` inside the model's last undo step. */
async function formatLastStep(
    model: editor.ITextModel,
    offset: number,
): Promise<void> {
    const version = model.getVersionId();
    const deadline = performance.now() + FORMAT_WAIT_MS;
    const edits = await requestStatementFormat(model, offset);
    try {
        if (
            !edits ||
            edits.length === 0 ||
            performance.now() > deadline ||
            model.isDisposed() ||
            model.getVersionId() !== version
        ) {
            return;
        }
        formatInBufferGesture(model.uri, () => {
            model.popStackElement();
            model.pushEditOperations(null, edits, () => null);
            model.pushStackElement();
        });
    } finally {
        stopBufferUndoCapturing(model.uri);
    }
}

/**
 * One gesture's writes to `model`. The buffer's doc, and so its peers' code,
 * takes them once, when the gesture ends. In the model, its undo step is
 * closed after every write and reopened by the next, so text typed during a
 * drag, or after a drag that never ended, is a step of its own.
 */
export class EditGesture {
    private readonly literals = new Map<string, TrackedLiteral>();
    /** Literals whose writes are dropped. */
    private readonly refused = new Set<string>();
    /** Where the last edit that changed more than literals landed. */
    private reshaped: ModelRanges | null = null;
    /** The model's version after the gesture's last write. */
    private version: number | null = null;
    /** The model's version when the doc last took the gesture's writes, moved on
     *  by each later write of it. */
    private landedVersion: number | null = null;

    /**
     * The user's selections follow the text, or stay at their positions in
     * `keepSelections` while it shows the model.
     */
    constructor(
        readonly model: editor.ITextModel,
        private readonly keepSelections: GestureEditor | null = null,
    ) {}

    /**
     * Replace literals, finding those not tracked yet with `locate`. `insert`
     * writes one it does not find; when it cannot, the gesture drops its
     * later writes.
     */
    writeLiterals<W extends LiteralWrite>(
        writes: readonly W[],
        locate: (source: string) => ReadonlyMap<string, SourceSpan>,
        insert?: (write: W) => boolean,
    ): void {
        if (this.model.isDisposed()) {
            return;
        }
        const wanted = writes.filter(({ key }) => !this.refused.has(key));
        const untracked = wanted.filter(({ key }) => !this.rangeOf(key));
        const spans =
            untracked.length > 0 ? locate(this.model.getValue()) : new Map();
        const missing = untracked.filter(({ key }) => !spans.has(key));
        for (const { key } of untracked) {
            const span = spans.get(key);
            if (span) {
                const range = rangeOfSpan(this.model, span);
                this.track(key, range, this.model.getValueInRange(range));
            }
        }
        const changes = wanted.flatMap((write) => {
            const { key } = write;
            const range = missing.includes(write) ? null : this.rangeOf(key);
            const current = this.literals.get(key)?.text ?? '';
            const text = write.text(current[0]);
            return range && text !== current ? [{ key, range, text }] : [];
        });
        if (changes.length > 0) {
            this.push(changes).forEach((range, i) =>
                this.track(changes[i].key, range, changes[i].text),
            );
        }
        for (const write of missing) {
            if (insert && !insert(write)) {
                this.refused.add(write.key);
            }
        }
    }

    /**
     * Replace a span of the text. A number or boolean put in place of another
     * is then tracked as literal `key`; anything else reshapes the code, so
     * the gesture's end formats its statement.
     */
    write(
        edit: SourceEdit,
        key?: string,
        options?: { format?: boolean },
    ): void {
        if (this.model.isDisposed()) {
            return;
        }
        const range = rangeOfSpan(this.model, edit);
        const current = this.model.getValueInRange(range);
        const changed = current !== edit.text;
        const [written] = changed
            ? this.push([{ range, text: edit.text }])
            : [range];
        const literal =
            isNumberOrBoolean(current) && isNumberOrBoolean(edit.text);
        if (literal && key !== undefined) {
            this.track(key, written, edit.text);
        } else if (!literal && changed && options?.format !== false) {
            this.reshaped?.clear();
            this.reshaped = this.placeAt(written);
        }
    }

    /**
     * Puts the writes so far in the doc, for a gesture whose end is far off, so
     * that what is typed meanwhile comes after them. Later ones join their undo
     * step until something else edits the model.
     */
    land(): void {
        const { landedVersion, model, version } = this;
        if (model.isDisposed()) {
            return;
        }
        landBufferGesture(model.uri, landedVersion === version);
        this.landedVersion = version;
    }

    /** Whether literal `key` is still as the gesture last wrote or found it. */
    holds(key: string): boolean {
        return this.rangeOf(key) !== null;
    }

    /** The gesture is over: format what it reshaped, in the same undo step. */
    end(): void {
        const { model, reshaped } = this;
        if (model.isDisposed()) {
            return;
        }
        landBufferGesture(model.uri);
        const range = reshaped?.getRange(0);
        if (range && this.version === model.getVersionId()) {
            void formatLastStep(model, this.offsetInside(range));
        } else {
            stopBufferUndoCapturing(model.uri);
        }
        reshaped?.clear();
        for (const { place } of this.literals.values()) {
            place.clear();
        }
        this.literals.clear();
        this.reshaped = null;
    }

    /** Apply edits to the gesture's undo step; the ranges their text holds. */
    private push(edits: ModelEdit[]): IRange[] {
        const { keepSelections, model } = this;
        const isContinuation = this.version === model.getVersionId();
        if (isContinuation) {
            model.popStackElement();
        } else {
            model.pushStackElement();
        }
        const selections =
            keepSelections?.getModel() === model
                ? keepSelections.getSelections()
                : null;
        let written: IRange[] = [];
        const offsets = edits
            .map(({ range, text }) => {
                const start = model.getOffsetAt({
                    column: range.startColumn,
                    lineNumber: range.startLineNumber,
                });
                const length = model.getValueLengthInRange(range);
                return { end: start + length, start, text };
            })
            .sort((a, b) => b.start - a.start);
        writeFromControl(() =>
            previewBufferGesture(model.uri, isContinuation, offsets, () => {
                model.pushEditOperations(selections, edits, (inverse) => {
                    written = inverse.map((edit) => edit.range);
                    return selections;
                });
            }),
        );
        model.pushStackElement();
        this.version = model.getVersionId();
        if (isContinuation && this.landedVersion !== null) {
            this.landedVersion = this.version;
        }
        return written;
    }

    private track(key: string, range: IRange, text: string): void {
        this.literals.get(key)?.place.clear();
        this.literals.set(key, { place: this.placeAt(range), text });
    }

    /** Where literal `key` is, or null when it is not tracked or something
     *  else has changed it. */
    private rangeOf(key: string): IRange | null {
        const literal = this.literals.get(key);
        const range = literal?.place.getRange(0);
        return range && this.model.getValueInRange(range) === literal?.text
            ? range
            : null;
    }

    private placeAt(range: IRange): ModelRanges {
        return createModelRanges(this.model, [range], Stickiness.AlwaysGrows);
    }

    /** An offset inside the statement edited at `range`: its first visible
     *  character, or the one before text that was taken out. */
    private offsetInside(range: Range): number {
        const start = this.model.getOffsetAt(range.getStartPosition());
        const visible = this.model.getValueInRange(range).search(/\S/);
        return visible === -1 ? Math.max(0, start - 1) : start + visible;
    }
}

/** `open` while it writes to `model`, or else a gesture that takes its place. */
export function gestureOn(
    open: EditGesture | null,
    model: editor.ITextModel,
    keepSelections: GestureEditor | null = null,
): EditGesture {
    if (open?.model === model) {
        return open;
    }
    open?.end();
    return new EditGesture(model, keepSelections);
}
