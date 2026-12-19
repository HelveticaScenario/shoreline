import type { CodeStyle } from '@shoreline/lang';
import { controlApplyEventToIntent } from '../../shared/liveControlSlotSync';
import type { SliderUnit } from '../../shared/dsl/sliderUnits';
import type { SessionControlApplyEvent } from '../../shared/sessionTypes';
import {
    previewSemanticIntent,
    resolveSessionRelPos,
} from '../session/sessionEditorBinding';
import { syncCommittedControlEvent } from './slotRunState';

/**
 * Show a peer's live control value in the buffer's model as a preview, and
 * record the event as the committed control intent of `shownBufferId`.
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
    const intent = isLive ? controlApplyEventToIntent(event) : null;
    if (intent) {
        const resolvedAnchor =
            (intent.kind === 'eq' || intent.kind === 'keyframes') &&
            intent.anchorRelPos
                ? (resolveSessionRelPos(
                      event.bufferPath,
                      intent.anchorRelPos,
                  ) ?? intent.anchorOffset)
                : undefined;
        previewSemanticIntent(event.bufferPath, intent, {
            resolvedAnchor,
            style: codeStyle,
        });
    }
    syncCommittedControlEvent(shownBufferId, event, codeStyle);
}

/**
 * Continuous volts ('number') and 'hz' sliders ramp over 80 ms during live
 * remote streaming (exceeding the ~33 ms send interval + network jitter) so
 * audio glides smoothly without stair-stepping, while discrete 'note'
 * sliders stay crisp.
 */
export function remoteSliderRampSeconds(
    unit: SliderUnit,
    live: boolean | undefined,
): number | undefined {
    return unit === 'number' || unit === 'hz'
        ? live
            ? 0.08
            : 0.03
        : undefined;
}
