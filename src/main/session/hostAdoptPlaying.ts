import type {
    HostSessionOptions,
    SessionClockState,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import { SlotRegistry } from '../dsl/slotRegistry';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { PlayingPatch } from './sessionTypesInternal';

/** Whether every peer accepts `patch`'s tempo and time signature on a clock. */
function isClockRate({ denominator, numerator, tempo }: PlayingPatch): boolean {
    const isMeter = (n: number) => Number.isInteger(n) && n >= 1 && n <= 64;
    return (
        Number.isFinite(tempo) &&
        tempo >= 1 &&
        tempo <= 999 &&
        isMeter(numerator) &&
        isMeter(denominator)
    );
}

/** A run of the patch the engine already plays, as a session's first run. */
export interface AdoptedRun {
    bufferPath: string;
    clock: SessionClockState;
    command: Omit<Extract<SessionPlaybackCommand, { kind: 'run' }>, 'seq'>;
    registry: SlotRegistry;
    /** What `registry`'s slots played as. */
    baselineSource: string;
}

/**
 * The run a session hosted while the engine plays starts from: the engine's
 * patch, from the buffer the renderer says plays it, on a clock that counts
 * the engine's own bars at its tempo, so the host's transport carries on
 * where it stands. An audition's run keeps the buffer's return point as the
 * baseline. Null when the engine is stopped, its patch came from another
 * buffer than the renderer's playing one, or that buffer lies outside the
 * session.
 */
export function adoptedRun(
    playing: HostSessionOptions['initialPlaying'],
    patch: PlayingPatch | null,
    senderId: string,
): AdoptedRun | null {
    if (!playing || !patch || patch.sourceId !== playing.sourceId) {
        return null;
    }
    let bufferPath: string;
    try {
        bufferPath = normalizeRelativePath(playing.path);
    } catch {
        return null;
    }
    if (!isClockRate(patch) || !Number.isFinite(patch.bar)) {
        return null;
    }
    const clock: SessionClockState = {
        denominator: patch.denominator,
        numerator: patch.numerator,
        originBar: patch.bar,
        originHostMs: patch.atMs,
        playing: true,
        tempo: patch.tempo,
    };
    const registry = new SlotRegistry();
    registry.commit(patch.baseline?.snapshots ?? patch.snapshots);
    return {
        baselineSource: patch.baseline?.source ?? patch.source,
        bufferPath,
        clock,
        command: {
            atBar: patch.bar,
            ...(patch.audition ? { audition: patch.audition } : {}),
            bufferPath,
            clock: { ...clock },
            kind: 'run',
            senderId,
            source: patch.source,
            trigger: 'Immediate',
        },
        registry,
    };
}
