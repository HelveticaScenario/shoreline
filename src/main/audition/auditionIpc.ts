import type { AUDITION_CHANNELS } from '../../shared/auditionIpc';
import type { IPCHandlers, IPC_CHANNELS } from '../../shared/ipcTypes';
import type { AuditionReturns } from './auditionReturns';

type AuditionChannel = keyof typeof AUDITION_CHANNELS;

export type RegisterAuditionHandler = <
    T extends AuditionChannel & keyof typeof IPC_CHANNELS,
>(
    channel: T,
    handler: IPCHandlers[(typeof IPC_CHANNELS)[T]],
) => void;

/** Registers the `AUDITION_*` handlers. */
export function registerAuditionIpc(
    register: RegisterAuditionHandler,
    returns: Pick<AuditionReturns, 'returnPoint'>,
): void {
    register('AUDITION_RETURN', async () => {
        const point = returns.returnPoint()?.point;
        return point
            ? { source: point.source, sourceId: point.sourceId }
            : null;
    });
}
