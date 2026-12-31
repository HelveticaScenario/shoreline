import { controlKey, type CodeStyle } from '@shoreline/lang';
import { GATE_HIGH_VOLTAGE } from '../../shared/dsl/buttonTypes';
import { setSmoothValue, setValue } from '../../shared/paramOps';
import type { SessionControlApplyEvent } from '../../shared/sessionTypes';
import type { SetModuleParam } from '../electronAPI';
import type { MixerController } from '../mixer/MixerController';
import { toSessionBufferPath } from '../session/sessionBridge';
import type { RunningPatchUi } from './patchUi';
import {
    applyRemoteCodePreview,
    remoteSliderRampSeconds,
} from './remoteControlPreview';

interface RemoteParamsPanel {
    applyRemoteParams(
        panelIndex: number,
        params: Record<string, unknown>,
    ): void;
}

/** What a peer's control change reaches in this window. */
export interface RemoteControlTarget {
    /** The buffer the running patch was built from. */
    shownBufferId: string | null;
    patchUi: Pick<RunningPatchUi, 'buttonDefs' | 'sliderDefs'>;
    codeStyle: CodeStyle;
    mixer: MixerController;
    eq: RemoteParamsPanel;
    keyframes: RemoteParamsPanel;
    setModuleParam: SetModuleParam;
    setSliderValue: (moduleId: string, value: number) => void;
    setButtonValue: (moduleId: string, value: boolean) => void;
}

/**
 * Show a peer's control change in this window's model of its buffer and, when
 * the running patch was built from that buffer, play it and show it on the
 * running control.
 */
export function applyRemoteControl(
    event: SessionControlApplyEvent,
    target: RemoteControlTarget,
): void {
    const running =
        toSessionBufferPath(target.shownBufferId) === event.bufferPath;
    applyRemoteCodePreview(
        event,
        running ? target.shownBufferId : null,
        target.codeStyle,
    );
    if (running) {
        playRemoteControl(event, target);
    }
}

/** Plays a control, but for the tempo, which the session's clock sets. */
function playRemoteControl(
    event: SessionControlApplyEvent,
    target: RemoteControlTarget,
): void {
    if (event.kind === 'slider') {
        const key = controlKey({ group: event.group, label: event.label });
        const def = target.patchUi.sliderDefs.find(
            (s) => controlKey(s) === key,
        );
        if (def) {
            const clamped = Math.min(def.max, Math.max(def.min, event.value));
            void target.setModuleParam(
                def.moduleId,
                '_smoothControl',
                setSmoothValue(
                    clamped,
                    remoteSliderRampSeconds(def.unit, event.live),
                ),
            );
            target.setSliderValue(def.moduleId, clamped);
        }
    } else if (event.kind === 'button') {
        const key = controlKey({ group: event.group, label: event.label });
        const def = target.patchUi.buttonDefs.find(
            (b) => controlKey(b) === key,
        );
        if (def) {
            void target.setModuleParam(
                def.moduleId,
                '$signal',
                setValue(event.pressed ? GATE_HIGH_VOLTAGE : 0),
            );
            target.setButtonValue(def.moduleId, event.pressed);
        }
    } else if (event.kind === 'mixer') {
        target.mixer.applyRemote(
            event.trackKey,
            event.action,
            event.live === true,
        );
    } else if (event.kind === 'inlinePanel') {
        const panel = event.panelKind === 'eq' ? target.eq : target.keyframes;
        panel.applyRemoteParams(event.panelIndex, event.params);
    }
}
