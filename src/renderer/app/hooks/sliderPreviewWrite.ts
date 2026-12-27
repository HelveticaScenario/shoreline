import { sliderLiteral } from '../../../shared/dsl/sliderLiteral';
import { setValue } from '../../../shared/paramOps';
import type { SliderView } from '../controlBinding';
import { findControlLiteralEdit } from '../controlLiteral';
import { setPlayingModuleParam } from '../playingModuleParam';
import {
    applySessionCodePreview,
    getSessionModelText,
} from '../../session/sessionEditorBinding';

/**
 * A step of a session drag of `slider`: preview `newValue` in its literal in
 * `bufferPath`'s model and play it. Returns the volts the module plays.
 */
export function previewSessionSlider(
    slider: SliderView,
    shown: readonly SliderView[],
    newValue: number,
    bufferPath: string,
): number {
    const source = getSessionModelText(bufferPath);
    const edit =
        source === null
            ? null
            : findControlLiteralEdit(
                  source,
                  'sliders',
                  slider,
                  shown,
                  (quote) => sliderLiteral(slider.unit, newValue, quote).text,
              );
    if (edit) {
        applySessionCodePreview(bufferPath, [edit]);
    }
    const { volts } = sliderLiteral(slider.unit, newValue, "'");
    if (slider.moduleId !== null) {
        void setPlayingModuleParam(
            slider.moduleId,
            '_smoothControl',
            setValue(volts),
        );
    }
    return volts;
}
