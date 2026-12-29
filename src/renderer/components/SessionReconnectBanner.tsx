import { useEffect, useState, useSyncExternalStore } from 'react';
import {
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import { Banner, Button } from './ui';

/** After this long, the host is more likely gone than its network. */
const LONG_MS = 60_000;

/** Tells a guest that it lost the host, and what still works until it is back. */
export function SessionReconnectBanner({ onLeave }: { onLeave: () => void }) {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    return snapshot.status === 'connected' && snapshot.reconnecting ? (
        <Reconnecting
            hostName={snapshot.hostName ?? 'the host'}
            onLeave={onLeave}
        />
    ) : null;
}

function Reconnecting({
    hostName,
    onLeave,
}: {
    hostName: string;
    onLeave: () => void;
}) {
    const [isLong, setIsLong] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => setIsLong(true), LONG_MS);
        return () => clearTimeout(timer);
    }, []);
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
            Lost the connection to {hostName}.{' '}
            {isLong
                ? 'Still reconnecting, but they may have ended the session. '
                : 'Reconnecting… '}
            The patch plays on, and what you type is shared once you are back.
        </Banner>
    );
}
