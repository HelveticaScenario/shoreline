import type { IPC_CHANNELS, IPCRequest, IPCResponse } from '../shared/ipcTypes';
import type { SONG_CHANNELS, SongIPCHandlers } from '../shared/song/songIpc';
import type { SongState } from '../shared/song/songTypes';

type InvokeIPC = <T extends keyof typeof IPC_CHANNELS>(
    channel: T,
    ...args: IPCRequest<(typeof IPC_CHANNELS)[T]>
) => IPCResponse<(typeof IPC_CHANNELS)[T]>;

type Handler<T extends keyof typeof SONG_CHANNELS> =
    SongIPCHandlers[(typeof SONG_CHANNELS)[T]];

/** A patch's song script: playing, stopping and following it. */
export interface SongAPI {
    start: Handler<'SONG_START'>;
    stop: Handler<'SONG_STOP'>;
    reattach: Handler<'SONG_REATTACH'>;
    hold: Handler<'SONG_HOLD'>;
    resume: Handler<'SONG_RESUME'>;
    step: Handler<'SONG_STEP'>;
    seek: Handler<'SONG_SEEK'>;
    preview: Handler<'SONG_PREVIEW'>;
    state: Handler<'SONG_STATE'>;
    show: Handler<'SONG_SHOW'>;
    /** Calls back with the song's state each time it changes. */
    onState: (callback: (state: SongState) => void) => () => void;
}

export function songApi(
    invokeIPC: InvokeIPC,
    onState: SongAPI['onState'],
): SongAPI {
    return {
        hold: (patchPath, trigger) =>
            invokeIPC('SONG_HOLD', patchPath, trigger),
        onState,
        preview: (patchPath, ref, text) =>
            invokeIPC('SONG_PREVIEW', patchPath, ref, text),
        reattach: (patchPath, slotName) =>
            invokeIPC('SONG_REATTACH', patchPath, slotName),
        resume: (patchPath, trigger) =>
            invokeIPC('SONG_RESUME', patchPath, trigger),
        seek: (patchPath, text, line) =>
            invokeIPC('SONG_SEEK', patchPath, text, line),
        start: (patchPath, text) => invokeIPC('SONG_START', patchPath, text),
        step: (patchPath, trigger) =>
            invokeIPC('SONG_STEP', patchPath, trigger),
        show: (patchPath, shown) => invokeIPC('SONG_SHOW', patchPath, shown),
        state: () => invokeIPC('SONG_STATE'),
        stop: (patchPath, trigger) =>
            invokeIPC('SONG_STOP', patchPath, trigger),
    };
}
