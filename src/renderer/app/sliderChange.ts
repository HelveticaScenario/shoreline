import type { ControlName } from '@shoreline/lang';
import { sliderLiteral } from '../../shared/dsl/sliderLiteral';
import { setValue } from '../../shared/paramOps';
import type { SetModuleParam } from '../electronAPI';
import type { SliderView } from './controlBinding';
import { writeControlLiteral } from './controlLiteral';
import type { EditGesture } from './editGesture';

/**
 * Mirror a slider drag into its buffer's `$slider` value literal and, when
 * the slider is live (`moduleId` non-null), into the audio engine. `shown` is
 * every slider the panel shows.
 *
 * @returns The volts written, as the rewritten literal parses back
 */
export function applySliderChange(
    slider: ControlName & Pick<SliderView, 'max' | 'min' | 'unit'>,
    shown: readonly ControlName[],
    newValue: number,
    moduleId: string | null,
    gesture: EditGesture | null,
    setModuleParam: SetModuleParam,
): number {
    writeControlLiteral(
        gesture,
        'sliders',
        slider,
        shown,
        (quote) => sliderLiteral(slider.unit, newValue, quote).text,
    );

    const written = sliderLiteral(slider.unit, newValue, "'").volts;
    if (moduleId !== null) {
        void setModuleParam(moduleId, '_smoothControl', setValue(written));
    }
    return written;
}
