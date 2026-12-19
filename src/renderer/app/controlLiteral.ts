import {
    dialectForPath,
    extractControls,
    findControl,
    isIncomplete,
    type ControlName,
    type PatchDialect,
    type SourceEdit,
} from '@shoreline/lang';
import type { EditGesture } from './editGesture';

/**
 * Locate the minimal `SourceEdit` that writes `text` over `control`'s value
 * literal in `source`, or null when the call is incomplete or missing.
 */
export function findControlLiteralEdit(
    source: string,
    dialect: PatchDialect | undefined,
    kind: 'buttons' | 'sliders',
    control: ControlName,
    shown: readonly ControlName[],
    text: (opening: string) => string,
): SourceEdit | null {
    const controls = extractControls(source, dialect)[kind];
    const found = findControl<(typeof controls)[number]>(
        controls,
        control,
        shown,
    );
    const span =
        !found || isIncomplete(found)
            ? null
            : 'valueRange' in found
              ? found.valueRange
              : found.stateRange;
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
    const dialect = gesture
        ? dialectForPath(gesture.model.uri.toString())
        : undefined;
    gesture?.writeLiterals([{ key: 'value', text }], (source) => {
        const controls = extractControls(source, dialect)[kind];
        const found = findControl<(typeof controls)[number]>(
            controls,
            control,
            shown,
        );
        const span =
            !found || isIncomplete(found)
                ? null
                : 'valueRange' in found
                  ? found.valueRange
                  : found.stateRange;
        return new Map(span ? [['value', span]] : []);
    });
}
