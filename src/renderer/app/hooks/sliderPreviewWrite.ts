import { failCommit } from '../../../shared/controlCommitValidation';
import { sliderLiteral } from '../../../shared/dsl/sliderLiteral';
import { setValue } from '../../../shared/paramOps';
import type { SliderView } from '../controlBinding';
import { findControlLiteralEdit } from '../controlLiteral';
import { setPlayingModuleParam } from '../playingModuleParam';
import {
    commitOfEdit,
    previewSemanticIntent,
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
    const { group, label, unit } = slider;
    previewSemanticIntent(
        bufferPath,
        { bufferPath, group, kind: 'slider', label, value: newValue },
        {
            commit(source) {
                const edit = findControlLiteralEdit(
                    source,
                    'sliders',
                    slider,
                    shown,
                    (quote) => sliderLiteral(unit, newValue, quote).text,
                );
                return edit
                    ? { ...commitOfEdit(source, edit), scale: slider }
                    : failCommit('missing');
            },
        },
    );
    const { volts } = sliderLiteral(unit, newValue, "'");
    if (slider.moduleId !== null) {
        void setPlayingModuleParam(
            slider.moduleId,
            '_smoothControl',
            setValue(volts),
        );
    }
    return volts;
}
