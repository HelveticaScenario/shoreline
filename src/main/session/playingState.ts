import {
    withControlPlaying,
    type PlayingControlOptions,
} from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/** What the engines play, or will once a queued update lands. */
export class PlayingState {
    constructor(
        public clock: SessionClockState,
        /** Null while nothing plays, and once the buffer that plays is gone. */
        public bufferPath: string | null = null,
        /** The command that made it play, or stop. */
        public lastPlayback: SessionPlaybackCommand | null = null,
    ) {}

    copy(): PlayingState {
        return new PlayingState(this.clock, this.bufferPath, this.lastPlayback);
    }

    isPlaying(path: string): boolean {
        return this.clock.playing && this.bufferPath === path;
    }

    /** What plays of `path`, or null if another buffer plays. */
    sourceOf(path: string): string | null {
        return this.isPlaying(path) && this.lastPlayback?.kind === 'run'
            ? this.lastPlayback.source
            : null;
    }

    /**
     * Takes `source` as what plays of `path`: the same program in another
     * layout, or with a control moved.
     */
    become(path: string, source: string): void {
        if (this.isPlaying(path) && this.lastPlayback?.kind === 'run') {
            this.lastPlayback = { ...this.lastPlayback, source };
        }
    }

    /** Writes a control that moved in what plays; returns whether that changed it. */
    move(
        path: string,
        intent: SemanticControlIntent,
        options: PlayingControlOptions,
    ): boolean {
        const playing = this.sourceOf(path);
        const source =
            playing === null
                ? null
                : withControlPlaying(playing, intent, options);
        if (source === null) {
            return false;
        }
        this.become(path, source);
        return true;
    }

    remapPath(oldPath: string, newPath: string): void {
        if (this.bufferPath !== null) {
            this.bufferPath = remapPath(this.bufferPath, oldPath, newPath);
        }
        if (this.lastPlayback?.kind === 'run') {
            const { bufferPath } = this.lastPlayback;
            this.lastPlayback = {
                ...this.lastPlayback,
                bufferPath: remapPath(bufferPath, oldPath, newPath),
            };
        }
    }

    /** Forgets the buffer that plays if it is at or under `path`. */
    deletePath(path: string): void {
        if (this.bufferPath !== null && matchesOrUnder(this.bufferPath, path)) {
            this.bufferPath = null;
        }
        if (
            this.lastPlayback?.kind === 'run' &&
            matchesOrUnder(this.lastPlayback.bufferPath, path)
        ) {
            this.lastPlayback = null;
        }
    }
}
