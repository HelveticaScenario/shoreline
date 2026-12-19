/**
 * The song's conductor (`shoreline-song`), an Electron `utilityProcess`:
 * it runs song scripts and tells Main when each cue plays.
 */
import { Conductor } from './conductor';
import type { MainToSongMessage, SongToMainMessage } from './protocol';

interface ParentPort {
    on(
        event: 'message',
        listener: (event: { data: MainToSongMessage }) => void,
    ): void;
    postMessage(message: SongToMainMessage): void;
}

const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!port) {
    throw new Error('shoreline-song runs as a utility process of Shoreline');
}
// A promise a script never awaited may reject, on an abort or by its own
// throw; it must not end the process, which plays every song.
process.on('unhandledRejection', (reason) => {
    console.error('[song] A promise the song never awaited failed:', reason);
});
const conductor = new Conductor((msg) => port.postMessage(msg));
port.on('message', ({ data }) => {
    conductor.handle(data);
    if (data.type === 'shutdown') {
        process.exit(0);
    }
});
