import { useSyncExternalStore } from 'react';
import { mixerControlLockId } from '../../shared/controlLockIds';
import type { MixerController } from '../mixer/MixerController';
import {
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import {
    getRemoteControlLock,
    type RemoteControlLockInfo,
} from '../session/sessionControlDrag';

/** The peers holding the locks on track `key`'s gain and pan, or null for each one free. */
export function useMixerRemoteLocks(
    mixer: MixerController,
    key: string,
): { gain: RemoteControlLockInfo | null; pan: RemoteControlLockInfo | null } {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const bufferPath = mixer.edits.getSessionBufferPath();
    return {
        gain: getRemoteControlLock(
            snapshot,
            bufferPath,
            mixerControlLockId(key, 'gain'),
        ),
        pan: getRemoteControlLock(
            snapshot,
            bufferPath,
            mixerControlLockId(key, 'pan'),
        ),
    };
}
