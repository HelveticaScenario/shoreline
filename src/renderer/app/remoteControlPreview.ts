import type { CodeStyle } from '@shoreline/lang';
import { controlLockIdForApplyEvent } from '../../shared/controlLockIds';
import { controlApplyEventToIntent } from '../../shared/liveControlSlotSync';
import type { SliderUnit } from '../../shared/dsl/sliderUnits';
import type { SessionControlApplyEvent } from '../../shared/sessionTypes';
import {
    getSessionModelText,
    previewSemanticIntent,
    resolveSessionRelPos,
} from '../session/sessionEditorBinding';
import { syncCommittedControlEvent } from './slotRunState';

/** The preview owner of a peer's live control that holds no lock. */
const REMOTE_PREVIEW_OWNER = 'remote';

/**
 * Show a peer's live control value in the buffer's model as a preview owned
 * by the control's lock, and record the event as the committed control
 * intent of `shownBufferId`.
 */
export function applyRemoteCodePreview(
    event: SessionControlApplyEvent,
    shownBufferId: string | null,
    codeStyle: CodeStyle,
): void {
    const isLive =
        (event.kind === 'slider' ||
            event.kind === 'mixer' ||
            event.kind === 'inlinePanel') &&
        event.live === true;
    const intent = controlApplyEventToIntent(event);
    const resolvedAnchor =
        intent &&
        (intent.kind === 'eq' || intent.kind === 'keyframes') &&
        intent.anchorRelPos
            ? (resolveSessionRelPos(event.bufferPath, intent.anchorRelPos) ??
              intent.anchorOffset)
            : undefined;
    if (intent && isLive) {
        previewSemanticIntent(event.bufferPath, intent, {
            owner: controlLockIdForApplyEvent(event) ?? REMOTE_PREVIEW_OWNER,
            resolvedAnchor,
            style: codeStyle,
        });
    }
    const source =
        resolvedAnchor === undefined
            ? null
            : getSessionModelText(event.bufferPath);
    syncCommittedControlEvent(
        shownBufferId,
        event,
        codeStyle,
        source !== null && resolvedAnchor !== undefined
            ? { offset: resolvedAnchor, source }
            : undefined,
    );
}

/** Ramp for a remote control value mid-drag, outlasting the ~33 ms send interval and network jitter. */
export const REMOTE_LIVE_RAMP_S = 0.08;
/** Ramp for a remote control's settled value. */
export const REMOTE_SETTLE_RAMP_S = 0.03;

/**
 * Continuous volts ('number') and 'hz' sliders ramp so remote audio glides
 * without stair-stepping, while discrete 'note' sliders stay crisp.
 */
export function remoteSliderRampSeconds(
    unit: SliderUnit,
    live: boolean | undefined,
): number | undefined {
    return unit === 'number' || unit === 'hz'
        ? live
            ? REMOTE_LIVE_RAMP_S
            : REMOTE_SETTLE_RAMP_S
        : undefined;
}
