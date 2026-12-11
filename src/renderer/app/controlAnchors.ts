import type { editor } from 'monaco-editor';
import {
    type ModelRanges,
    createModelRanges,
    rangeOnLine,
} from './modelAnchors';

/** A running control whose call site should be anchored. */
interface AnchoredControl {
    moduleId: string;
    /** The factory's name, e.g. `$slider`, as written at the call site. */
    fnName: string;
    sourceLocation?: { line: number; column: number };
}

/** Tracked anchors on a running patch's control calls. */
export interface ControlAnchors extends Pick<ModelRanges, 'clear'> {
    /** The model the patch was evaluated from. */
    readonly model: editor.ITextModel;
    /**
     * Offset of the running control's call in its model, or null when the
     * control has no anchor or its callee name has been edited or deleted.
     */
    offsetOf(moduleId: string): number | null;
}

/**
 * Anchor each control's callee name in `model`, the one the patch was
 * evaluated from, so a running control stays bound to its call however the
 * code around it, including the call's own label, changes. Locations come from
 * the submit-time source; a call site the live document no longer has at that
 * position (edited during the async round-trip) gets no anchor.
 */
export function createControlAnchors(
    model: editor.ITextModel,
    controls: readonly AnchoredControl[],
): ControlAnchors {
    const ranges = createModelRanges(
        model,
        controls.map(({ fnName, sourceLocation: loc }) =>
            loc &&
            loc.line <= model.getLineCount() &&
            model.getLineContent(loc.line).startsWith(fnName, loc.column - 1)
                ? rangeOnLine(loc, fnName.length)
                : null,
        ),
    );
    return {
        clear: ranges.clear,
        model,
        offsetOf(moduleId) {
            const index = controls.findIndex((c) => c.moduleId === moduleId);
            const range = ranges.getRange(index);
            return range &&
                model.getValueLengthInRange(range) ===
                    controls[index].fnName.length
                ? model.getOffsetAt(range.getStartPosition())
                : null;
        },
    };
}
