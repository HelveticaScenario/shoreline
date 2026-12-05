import { numberText, quoteText, type ControlName } from '@shoreline/lang';
import {
    formatHzLiteral,
    parseSliderValue,
    voltsToHz,
    voltsToNoteName,
} from '../../shared/dsl/sliderUnits';
import { controlParams } from '../../shared/dsl/controlRanges';
import type { SliderUnit } from '../../shared/dsl/sliderUnits';
import type { SetModuleParam } from '../electronAPI';
import type { SliderView } from './controlBinding';
import { writeControlLiteral } from './controlLiteral';
import type { EditGesture } from './editGesture';

/**
 * Format slider volts as a source literal in the slider's own unit, keeping
 * the quote style of the literal it replaces. Also returns the volts that
 * literal parses back to, so the engine and the code agree exactly.
 */
function sliderLiteral(
    unit: SliderUnit,
    volts: number,
    quote: string,
): { text: string; volts: number } {
    if (unit === 'number') {
        const text = numberText(volts);
        return { text, volts: Number(text) };
    }
    const body =
        unit === 'hz'
            ? formatHzLiteral(voltsToHz(volts))
            : voltsToNoteName(volts);
    const q = quote === '"' || quote === '`' ? quote : "'";
    return { text: quoteText(body, q), volts: parseSliderValue(body).volts };
}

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
        void setModuleParam(
            moduleId,
            '_smoothControl',
            controlParams(slider, written),
        );
    }
    return written;
}
