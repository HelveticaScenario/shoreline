import { useSyncExternalStore } from 'react';
import { mixerControlLockId } from '../../shared/controlLockIds';
import {
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import {
    getRemoteControlLock,
    type RemoteControlLockInfo,
} from '../session/sessionControlDrag';
import type { MixerController } from './MixerController';

/** The peer moving `control` of track `key`, or null while no peer is. */
export function useControlLock(
    mixer: MixerController,
    key: string,
    control: string,
): RemoteControlLockInfo | null {
    const { snapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    return getRemoteControlLock(
        snapshot,
        mixer.edits.getSessionBufferPath(),
        mixerControlLockId(key, control),
    );
}
