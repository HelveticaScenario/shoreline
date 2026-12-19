import { sliderLiteral } from '../../../shared/dsl/sliderLiteral';
import { setValue } from '../../../shared/paramOps';
import electronAPI from '../../electronAPI';
import type { SliderView } from '../controlBinding';
import { findControlLiteralEdit } from '../controlLiteral';
import type { EditGesture } from '../editGesture';
import { applySliderChange } from '../sliderChange';
import { setSessionApplyingRemote } from '../../session/sessionBridge';
import {
    applySessionCodePreview,
    getSessionModelText,
} from '../../session/sessionEditorBinding';

function withLocalSessionPreview<T>(fn: () => T): T {
    setSessionApplyingRemote(true);
    try {
        return fn();
    } finally {
        setSessionApplyingRemote(false);
    }
}

export interface SliderWrite {
    /** The volts written to the slider's module. */
    written: number;
    /** The value went into the buffer as an uncommitted preview. */
    usedPreview: boolean;
    /** The buffer the preview targets: the session path, or the solo buffer id. */
    previewTarget: string | null;
}

/**
 * Write `newValue` into `slider`'s literal and module: as a live preview of
 * the bound model when it has one, otherwise as a direct gesture edit.
 */
export function writeSliderValue(
    slider: SliderView,
    shown: readonly SliderView[],
    newValue: number,
    bufferPath: string | null,
    bufferId: string | null,
    gesture: () => EditGesture | null,
): SliderWrite {
    const previewTarget = bufferPath ?? bufferId;
    const modelText =
        previewTarget !== null ? getSessionModelText(previewTarget) : null;
    const previewEdit =
        modelText !== null
            ? findControlLiteralEdit(
                  modelText,
                  'sliders',
                  slider,
                  shown,
                  (quote) => sliderLiteral(slider.unit, newValue, quote).text,
              )
            : null;
    if (
        previewTarget !== null &&
        modelText !== null &&
        (previewEdit === null ||
            applySessionCodePreview(previewTarget, [previewEdit]))
    ) {
        const written = sliderLiteral(slider.unit, newValue, "'").volts;
        if (slider.moduleId !== null) {
            void electronAPI.synthesizer.setModuleParam(
                slider.moduleId,
                '_smoothControl',
                setValue(written),
            );
        }
        return { previewTarget, usedPreview: true, written };
    }
    const runWrite = () =>
        applySliderChange(
            slider,
            shown,
            newValue,
            slider.moduleId,
            gesture(),
            electronAPI.synthesizer.setModuleParam,
        );
    const written = bufferPath ? withLocalSessionPreview(runWrite) : runWrite();
    return { previewTarget, usedPreview: false, written };
}
