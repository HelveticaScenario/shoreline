import {
    dialectForPath,
    extractControls,
    findControl,
    isIncomplete,
    type ControlName,
} from '@shoreline/lang';
import type { EditGesture } from './editGesture';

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
