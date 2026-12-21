/**
 * What a patch run is busy with between Run and the patch being staged,
 * reported by Main as the run moves through its stages.
 */
export type RunActivity =
    | { kind: 'loadingSamples'; done: number; total: number }
    | { kind: 'compiling' }
    | { kind: 'preparing' }
    | { kind: 'waitingForPeers' }
    /** The run is ready and waits for a bar of the transport, which is not busy work. */
    | { kind: 'waitingForBar' };
