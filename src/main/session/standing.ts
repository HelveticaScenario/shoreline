import {
    withControlPlaying,
    type PlayingControlOptions,
} from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { hostMsAtBar, settleClockAtHostMs } from './clockSync';
import { retimeActive, retimeClock } from './hostRunClock';
import { matchesOrUnder, remapPath } from './sessionPathMaps';

/** What plays, or will once the run that waits for its bar lands. */
export interface Standing {
    readonly activeBufferPath: string | null;
    readonly clock: SessionClockState;
    readonly lastPlayback: SessionPlaybackCommand | null;
}

/** What plays of `path`, or null if another buffer plays. */
export function playingSourceIn(
    { activeBufferPath, clock, lastPlayback }: Standing,
    path: string,
): string | null {
    return clock.playing &&
        activeBufferPath === path &&
        lastPlayback?.kind === 'run'
        ? lastPlayback.source
        : null;
}

/** `standing` with `source` as what plays, if a run plays. */
function withSource(standing: Standing, source: string): Standing {
    const { lastPlayback } = standing;
    return lastPlayback?.kind === 'run' && lastPlayback.source !== source
        ? { ...standing, lastPlayback: { ...lastPlayback, source } }
        : standing;
}

/** `standing` with a control of `path` moved. */
export function withControlMoved(
    standing: Standing,
    path: string,
    intent: SemanticControlIntent,
    options: PlayingControlOptions,
): Standing {
    const playing = playingSourceIn(standing, path);
    const source =
        playing === null ? null : withControlPlaying(playing, intent, options);
    return source === null ? standing : withSource(standing, source);
}

/** `standing` with `path`, if it plays, at `tempo` from `now` on. */
export function withTempo(
    standing: Standing,
    path: string,
    tempo: number,
    now: number,
): Standing {
    if (playingSourceIn(standing, path) === null) {
        return standing;
    }
    const settled = settleClockAtHostMs(standing.clock, now);
    if (settled.tempo === tempo && (settled.nextTempo ?? tempo) === tempo) {
        return standing;
    }
    return withClock(standing, retimeClock(settled, now, tempo), now);
}

/** `standing`, whose run waits to replace another patch, with that patch at `tempo`
 *  from `now` until it does. */
export function withTempoUntilLanding(
    standing: Standing,
    tempo: number,
    now: number,
): Standing {
    return standing.clock.tempo === tempo
        ? standing
        : withClock(standing, retimeActive(standing.clock, now, tempo), now);
}

function withClock(
    standing: Standing,
    clock: SessionClockState,
    now: number,
): Standing {
    const { lastPlayback: last } = standing;
    // A run that waits for its bar lands by the clock it plays with.
    const isWaiting =
        last?.kind === 'run' &&
        last.atBar !== undefined &&
        hostMsAtBar(last.clock, last.atBar) > now;
    return {
        ...standing,
        clock,
        lastPlayback: isWaiting ? { ...last, clock: { ...clock } } : last,
    };
}

/** `standing` with `source`, the same program in another layout, playing of `path`. */
export function withLayout(
    standing: Standing,
    path: string,
    source: string,
): Standing {
    return playingSourceIn(standing, path) === null
        ? standing
        : withSource(standing, source);
}

export function withPathRenamed(
    standing: Standing,
    oldPath: string,
    newPath: string,
): Standing {
    const { activeBufferPath, lastPlayback } = standing;
    const moved = (path: string) => remapPath(path, oldPath, newPath);
    return {
        ...standing,
        activeBufferPath: activeBufferPath && moved(activeBufferPath),
        lastPlayback:
            lastPlayback?.kind === 'run'
                ? {
                      ...lastPlayback,
                      bufferPath: moved(lastPlayback.bufferPath),
                  }
                : lastPlayback,
    };
}

export function withPathDeleted(standing: Standing, path: string): Standing {
    const { activeBufferPath, lastPlayback } = standing;
    const isGone = (each: string) => matchesOrUnder(each, path);
    return {
        ...standing,
        activeBufferPath:
            activeBufferPath && isGone(activeBufferPath)
                ? null
                : activeBufferPath,
        lastPlayback:
            lastPlayback?.kind === 'run' && isGone(lastPlayback.bufferPath)
                ? null
                : lastPlayback,
    };
}
