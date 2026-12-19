import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { isInMultiplayerSession } from '../session/sessionBridge';
import type { WritablePanel } from './codeWriter';

/** Minimum interval between live best-effort inline panel updates streamed to peers (~30 Hz). */
const LIVE_PANEL_THROTTLE_MS = 33;

export type InlinePanelPreviewIntent = Extract<
    SemanticControlIntent,
    { kind: 'eq' | 'keyframes' }
>;

export function asInlinePreviewIntent(
    intent: SemanticControlIntent | null,
): InlinePanelPreviewIntent | undefined {
    return intent && (intent.kind === 'eq' || intent.kind === 'keyframes')
        ? intent
        : undefined;
}

interface BroadcastState {
    lastSentAt: number;
    pending: {
        bufferPath: string;
        previewIntent?: InlinePanelPreviewIntent;
    } | null;
    timer: ReturnType<typeof setTimeout> | null;
}

type SendLive = (
    bufferPath: string,
    previewIntent?: InlinePanelPreviewIntent,
) => void;

/** Leading+trailing throttle state for live mid-drag panel streaming. */
export class PanelLiveBroadcasts {
    private readonly states = new WeakMap<WritablePanel, BroadcastState>();

    clear(panel: WritablePanel): void {
        const state = this.states.get(panel);
        if (!state) {
            return;
        }
        if (state.timer !== null) {
            clearTimeout(state.timer);
            state.timer = null;
        }
        state.pending = null;
    }

    /** Stream `panel`'s live params through `send`, at most once per throttle interval. */
    queue(
        bufferPath: string,
        panel: WritablePanel,
        previewIntent: InlinePanelPreviewIntent | undefined,
        send: SendLive,
    ): void {
        let state = this.states.get(panel);
        if (!state) {
            state = { lastSentAt: 0, pending: null, timer: null };
            this.states.set(panel, state);
        }
        const now = Date.now();
        const elapsed = now - state.lastSentAt;
        if (elapsed >= LIVE_PANEL_THROTTLE_MS && state.timer === null) {
            state.lastSentAt = now;
            state.pending = null;
            send(bufferPath, previewIntent);
            return;
        }
        state.pending = { bufferPath, previewIntent };
        if (state.timer === null) {
            const throttled = state;
            const wait = Math.max(1, LIVE_PANEL_THROTTLE_MS - elapsed);
            throttled.timer = setTimeout(() => {
                throttled.timer = null;
                const pending = throttled.pending;
                throttled.pending = null;
                if (!pending || !isInMultiplayerSession()) {
                    return;
                }
                throttled.lastSentAt = Date.now();
                send(pending.bufferPath, pending.previewIntent);
            }, wait);
        }
    }
}
