import { Play } from 'lucide-react';
import { backToBuffer, clickTrigger } from './auditionActions';
import { useAudition } from './auditionState';
import './AuditionChip.css';

/**
 * Names the history node auditioned in place of the buffer, and who
 * launched it in a session, with Back to buffer. It pulses while the
 * audition waits for its bar or beat; nothing shows while the buffer plays.
 */
export function AuditionChip() {
    const { queued, sounding } = useAudition();
    const waiting = queued !== null && queued !== 'buffer';
    const mark = waiting ? queued : sounding === 'buffer' ? null : sounding;
    if (mark === null) {
        return null;
    }
    const returning = queued === 'buffer';
    return (
        <span
            className="audition-chip"
            role="status"
            data-queued={waiting || undefined}
            title={waiting ? `${mark.label} plays at its bar` : undefined}
        >
            <Play className="audition-chip-icon" size={10} aria-hidden />
            <span className="audition-chip-label">{mark.label}</span>
            {mark.by && <span className="audition-chip-by">· {mark.by}</span>}
            <button
                className="audition-chip-back"
                data-queued={returning || undefined}
                title="Return to the buffer at the next bar (Shift: next beat)"
                onClick={(event) => backToBuffer(clickTrigger(event))}
            >
                Back to buffer
            </button>
        </span>
    );
}
