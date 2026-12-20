import { Pause, Play, RotateCw, Square, StepForward } from 'lucide-react';
import type { QueuedTrigger } from '@modular/core';
import type { SongStartRefusal, SongState } from '../../shared/song/songTypes';
import { clickTrigger } from '../audition/auditionActions';
import { useTransport } from '../app/transportStore';
import { fileName } from '../utils/fileName';
import { cueProgress, holding } from './songProgress';

const STATUS_TEXT: Record<SongState['status'], string> = {
    ended: 'Ended',
    error: 'Stopped by an error',
    playing: 'Playing',
    stopped: 'Stopped',
};

/** The cue that plays and how far into it, re-read with every transport poll. */
function CueProgress({ state }: { state: SongState }) {
    const progress = cueProgress(state, useTransport());
    return progress === null ? null : (
        <span
            className="song-cue"
            data-error={state.cue?.error ? '' : undefined}
        >
            {progress}
        </span>
    );
}

/**
 * Whether Step has a cue to go to: not once `arrange()` has returned or
 * thrown and nothing waits after the cue that plays.
 */
export const canStep = (state: SongState): boolean =>
    state.status === 'playing' || state.next !== null;

/**
 * Hold, or Resume while held or a hold waits, and Step: each at the next
 * bar, Shift at the next beat.
 */
function DebugButtons({
    state,
    enabled,
    onHold,
    onResume,
    onStep,
}: {
    state: SongState;
    enabled: boolean;
    onHold: (trigger: QueuedTrigger) => void;
    onResume: (trigger: QueuedTrigger) => void;
    onStep: (trigger: QueuedTrigger) => void;
}) {
    const held = holding(state);
    return (
        <>
            <button
                className="song-hold"
                disabled={!enabled}
                aria-pressed={enabled && held}
                onClick={(event) =>
                    (held ? onResume : onHold)(clickTrigger(event))
                }
                title={
                    held
                        ? 'Carry the arrangement on from where it stands at the next bar (Shift: next beat)'
                        : 'Loop what plays from the next bar, the arrangement standing still (Shift: next beat)'
                }
            >
                {held ? <Play size={12} /> : <Pause size={12} />}
                {held ? 'Resume' : 'Hold'}
            </button>
            <button
                className="song-step"
                disabled={!enabled || !canStep(state)}
                onClick={(event) => onStep(clickTrigger(event))}
                title="Play the next cue from the next bar and hold on it (Shift: next beat)"
            >
                <StepForward size={12} />
                Step
            </button>
        </>
    );
}

/** A line of the script, which puts the cursor there when clicked. */
function LineLink({
    line,
    onReveal,
}: {
    line: number;
    onReveal: (line: number) => void;
}) {
    return (
        <button className="song-line" onClick={() => onReveal(line)}>
            line {line}
        </button>
    );
}

/**
 * The song pane's header: Play (Reload while the song plays this patch),
 * Stop, Hold or Resume and Step (each with Shift: at the next beat), what
 * plays, and what keeps the script or a cue from playing.
 */
export function SongTransport({
    state,
    patchPath,
    refusal,
    onPlay,
    onStop,
    onHold,
    onResume,
    onStep,
    onReveal,
}: {
    state: SongState;
    patchPath: string;
    /** Why the last Play, Reload, Step or Run from Cursor did not run, if it didn't. */
    refusal: SongStartRefusal | null;
    onPlay: () => void;
    onStop: (trigger: QueuedTrigger) => void;
    onHold: (trigger: QueuedTrigger) => void;
    onResume: (trigger: QueuedTrigger) => void;
    onStep: (trigger: QueuedTrigger) => void;
    onReveal: (line: number) => void;
}) {
    const ours = state.patchPath === patchPath && state.status !== 'stopped';
    const elsewhere =
        !ours && state.status !== 'stopped' && state.patchPath !== null;
    const error = refusal ?? (ours ? state.error : null);
    return (
        <div className="song-transport">
            <div className="song-transport-row">
                <button
                    className="song-play"
                    onClick={onPlay}
                    title={
                        ours
                            ? 'Play the script as it is now, from where the song is'
                            : 'Play the song from the next bar'
                    }
                >
                    {ours ? <RotateCw size={12} /> : <Play size={12} />}
                    {ours ? 'Reload' : 'Play'}
                </button>
                <button
                    className="song-stop"
                    disabled={!ours}
                    onClick={(event) => onStop(clickTrigger(event))}
                    title="Hand the song's tracks back to your buffer at the next bar (Shift: next beat)"
                >
                    <Square size={12} />
                    Stop
                </button>
                <DebugButtons
                    state={state}
                    enabled={ours}
                    onHold={onHold}
                    onResume={onResume}
                    onStep={onStep}
                />
                <span className="song-status" role="status">
                    {elsewhere
                        ? `Playing ${fileName(state.patchPath ?? '')}`
                        : ours && state.held && state.status !== 'error'
                          ? 'Held'
                          : STATUS_TEXT[ours ? state.status : 'stopped']}
                </span>
                {ours && <CueProgress state={state} />}
            </div>
            {ours && state.cue?.error && (
                <p className="song-message" data-kind="error">
                    {state.cue.error} (
                    <LineLink line={state.cue.line} onReveal={onReveal} />)
                </p>
            )}
            {error && (
                <p className="song-message" data-kind="error">
                    {error.message}
                    {error.line !== undefined && (
                        <>
                            {' '}
                            (<LineLink line={error.line} onReveal={onReveal} />)
                        </>
                    )}
                </p>
            )}
            {ours && state.problems.length > 0 && (
                <ul className="song-problems" aria-label="Problems">
                    {state.problems.map((problem) => (
                        <li key={`${problem.line}:${problem.ref}`}>
                            <LineLink line={problem.line} onReveal={onReveal} />{' '}
                            {problem.ref}: {problem.message}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
