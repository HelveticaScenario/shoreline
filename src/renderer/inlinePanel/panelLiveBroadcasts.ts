import type { SemanticControlIntent } from '../../shared/sessionTypes';
import { LiveThrottle } from '../session/liveThrottle';
import type { WritablePanel } from './codeWriter';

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

type SendLive = (
    bufferPath: string,
    previewIntent?: InlinePanelPreviewIntent,
) => void;

interface LiveParams {
    bufferPath: string;
    previewIntent?: InlinePanelPreviewIntent;
    send: SendLive;
}

/** Each panel's live mid-drag params streamed to peers. */
export class PanelLiveBroadcasts {
    private readonly throttles = new WeakMap<
        WritablePanel,
        LiveThrottle<LiveParams>
    >();

    clear(panel: WritablePanel): void {
        this.throttles.get(panel)?.clear();
    }

    /** Stream `panel`'s live params through `send`, at most once per throttle interval. */
    queue(
        bufferPath: string,
        panel: WritablePanel,
        previewIntent: InlinePanelPreviewIntent | undefined,
        send: SendLive,
    ): void {
        let throttle = this.throttles.get(panel);
        if (!throttle) {
            throttle = new LiveThrottle<LiveParams>((params) =>
                params.send(params.bufferPath, params.previewIntent),
            );
            this.throttles.set(panel, throttle);
        }
        throttle.queue({ bufferPath, previewIntent, send });
    }
}
