import type {
    AUDITION_CHANNELS,
    AuditionIPCHandlers,
} from '../shared/auditionIpc';
import type { IPC_CHANNELS, IPCRequest, IPCResponse } from '../shared/ipcTypes';

type InvokeIPC = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
) => IPCResponse<(typeof IPC_CHANNELS)[T]>;

type Handler<T extends keyof typeof AUDITION_CHANNELS> =
    AuditionIPCHandlers[(typeof AUDITION_CHANNELS)[T]];

/** Auditioning history nodes without touching the buffer. */
export interface AuditionAPI {
    returnPoint: Handler<'AUDITION_RETURN'>;
}

export function auditionApi(invokeIPC: InvokeIPC): AuditionAPI {
    return {
        returnPoint: () => invokeIPC('AUDITION_RETURN'),
    };
}
