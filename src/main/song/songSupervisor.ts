import type { MainToSongMessage, SongToMainMessage } from '../../song/protocol';
import { UtilityChild } from '../utilityChild';
import type { ConductorMessage } from './songPending';

const RESTART_WAITS_MS = [100, 500, 2000];

/**
 * Keeps the song's conductor process, `shoreline-song`, which starts with the
 * first song. A run it was running when it exited is lost, which `lost` hears.
 */
export class SongSupervisor {
    private failed: string | null = null;
    private readonly child: UtilityChild<MainToSongMessage, SongToMainMessage>;

    constructor(
        message: (msg: ConductorMessage) => void,
        lost: (reason: string) => void,
    ) {
        this.child = new UtilityChild({
            entryFile: 'shoreline-song.mjs',
            hooks: {
                exited: () =>
                    lost('The song stopped: its process exited or froze.'),
                failed: () => {
                    this.failed =
                        'Songs are unavailable: their process keeps failing.';
                },
                message,
                restartDue: () => this.child.start(),
                restarting: () => {},
            },
            ping: (id) => ({ id, type: 'ping' }),
            restartWaitsMs: RESTART_WAITS_MS,
            serviceName: 'shoreline-song',
        });
    }

    /** Why no song can run now, or null when one can. */
    unavailable(): string | null {
        if (this.failed !== null) {
            return this.failed;
        }
        return this.child.start() === 'missing'
            ? 'Songs are unavailable: this build lacks their process.'
            : null;
    }

    post(msg: MainToSongMessage): void {
        this.child.post(msg);
    }

    shutdown(): void {
        this.child.shutdown({ type: 'shutdown' });
    }
}
