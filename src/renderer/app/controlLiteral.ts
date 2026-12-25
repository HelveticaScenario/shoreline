import {
    extractControls,
    findControl,
    isIncomplete,
    type ControlName,
    type SourceEdit,
    type SourceSpan,
} from '@shoreline/lang';
import type { EditGesture } from './editGesture';

/** The span of `control`'s value literal in `source`, or null when the call
 *  is incomplete or missing. */
function controlValueSpan(
    source: string,
    kind: 'buttons' | 'sliders',
    control: ControlName,
    shown: readonly ControlName[],
): SourceSpan | null {
    const controls = extractControls(source)[kind];
    const found = findControl<(typeof controls)[number]>(
        controls,
        control,
        shown,
    );
    if (!found || isIncomplete(found)) {
        return null;
    }
    return 'valueRange' in found ? found.valueRange : found.stateRange;
}

/**
 * Locate the minimal `SourceEdit` that writes `text` over `control`'s value
 * literal in `source`, or null when the call is incomplete or missing.
 */
export function findControlLiteralEdit(
    source: string,
    kind: 'buttons' | 'sliders',
    control: ControlName,
    shown: readonly ControlName[],
    text: (opening: string) => string,
): SourceEdit | null {
    const span = controlValueSpan(source, kind, control, shown);
    if (!span) {
        return null;
    }
    const replacement = text(source[span.start] ?? "'");
    if (source.slice(span.start, span.end) === replacement) {
        return null;
    }
    return {
        end: span.end,
        start: span.start,
        text: replacement,
    };
}

/**
 * Write `text` over the literal that holds the value of `control`, one of the
 * `shown` sliders or buttons, when its call is complete and has one.
 */
export function writeControlLiteral(
    gesture: EditGesture | null,
    kind: 'buttons' | 'sliders',
    control: ControlName,
    shown: readonly ControlName[],
    text: (opening: string) => string,
): void {
    gesture?.writeLiterals([{ key: 'value', text }], (source) => {
        const span = controlValueSpan(source, kind, control, shown);
        return new Map(span ? [['value', span]] : []);
    });
}
