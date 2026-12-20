import type { MainToSongMessage, SongToMainMessage } from './protocol';
import { SongRun } from './songRun';

/**
 * Runs song scripts as Main asks: each run in a context of its own, kept
 * until Main aborts it, so a reload starts the new run before the old one
 * stops. It never touches the engine or files; it only says when each cue
 * plays.
 */
export class Conductor {
    private readonly runs = new Map<number, SongRun>();

    /**
     * `timeoutMs` bounds how long a script runs between awaits, and
     * `seekMaxCues` how many cues a seek plays on the way to its line.
     */
    constructor(
        private readonly send: (msg: SongToMainMessage) => void,
        private readonly timeoutMs?: number,
        private readonly seekMaxCues?: number,
    ) {}

    handle(msg: MainToSongMessage): void {
        switch (msg.type) {
            case 'run': {
                if (this.runs.has(msg.runId)) {
                    return;
                }
                const run = new SongRun(
                    msg.runId,
                    msg.position,
                    msg.beatsPerBar,
                    this.send,
                    msg.sourceMap,
                    msg.presses,
                    this.timeoutMs,
                    this.seekMaxCues,
                );
                this.runs.set(msg.runId, run);
                run.start(msg.code, msg.seek ?? null, msg.landed ?? null);
                const at = run.landed;
                if (!run.failed) {
                    this.send({
                        runId: msg.runId,
                        type: 'started',
                        ...(at === null ? {} : { at }),
                    });
                }
                return;
            }
            case 'clock':
                this.runs
                    .get(msg.runId)
                    ?.advance(msg.position, msg.beatsPerBar);
                return;
            case 'midi':
                this.runs
                    .get(msg.runId)
                    ?.deliver(msg.event, msg.position, msg.song);
                return;
            case 'abort':
                this.runs.get(msg.runId)?.close();
                this.runs.delete(msg.runId);
                return;
            case 'ping':
                this.send({ id: msg.id, type: 'pong' });
                return;
            case 'shutdown':
                for (const run of this.runs.values()) {
                    run.close();
                }
                this.runs.clear();
                return;
        }
    }
}
