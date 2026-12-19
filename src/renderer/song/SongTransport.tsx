import { Play, RotateCw, Square } from 'lucide-react';
import type { QueuedTrigger } from '@modular/core';
import type { SongStartRefusal, SongState } from '../../shared/song/songTypes';
import { clickTrigger } from '../audition/auditionActions';
import { useTransport } from '../app/transportStore';
import { fileName } from '../utils/fileName';
import { cueProgress } from './songProgress';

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
 * Stop (Shift: at the next beat), what plays, and what keeps the script or
 * a cue from playing.
 */
export function SongTransport({
    state,
    patchPath,
    refusal,
    onPlay,
    onStop,
    onReveal,
}: {
    state: SongState;
    patchPath: string;
    /** Why the last Play or Reload did not run, if it didn't. */
    refusal: SongStartRefusal | null;
    onPlay: () => void;
    onStop: (trigger: QueuedTrigger) => void;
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
                <span className="song-status" role="status">
                    {elsewhere
                        ? `Playing ${fileName(state.patchPath ?? '')}`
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
