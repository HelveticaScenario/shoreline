import { useSyncExternalStore } from 'react';
import {
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import { Banner, Button } from './ui';

/** Tells a guest that it lost the host, and what still works until it is back. */
export function SessionReconnectBanner({ onLeave }: { onLeave: () => void }) {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    if (snapshot.status !== 'connected' || !snapshot.reconnecting) {
        return null;
    }
    return (
        <Banner
            tone="warning"
            role="status"
            aria-live="polite"
            actions={
                <Button size="sm" onClick={onLeave}>
                    Leave Session
                </Button>
            }
        >
            Lost the connection to {snapshot.hostName ?? 'the host'}.
            Reconnecting… The patch plays on, and what you type is shared once
            you are back.
        </Banner>
    );
}
