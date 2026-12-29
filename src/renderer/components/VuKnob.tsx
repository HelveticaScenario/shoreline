import type React from 'react';
import { knobDragValue, type KnobRange } from '../mixer/knobPaint';
import type { MixerController } from '../mixer/MixerController';
import type { KnobId } from '../mixer/mixerKnobId';
import { useControlGesture } from '../mixer/useControlGesture';
import { useControlLock } from '../mixer/useControlLock';
import { KnobFace } from './KnobFace';

/**
 * Knob `id` of the track named `trackKey`. Vertical drag or the arrow keys
 * set the value live and the release commits it; right-click commits
 * `resetValue`. A Ctrl/Cmd
 * drag edits the source only, showing a faded ghost pointer at the code-side
 * value while it diverges from the audio, and Ctrl/Cmd right-click reverts
 * the source to the audio's value. A locked knob (a signal-driven value)
 * takes no input and registers its SVG for the meter loop to paint.
 */
export function Knob({
    mixer,
    trackKey,
    id,
    label,
    value,
    ghost,
    range,
    step,
    resetValue,
    locked,
    detent,
    className,
    name,
    title,
}: {
    mixer: MixerController;
    trackKey: string;
    id: KnobId;
    /** The track's name as its strip shows it. */
    label: string;
    value: number;
    /** Code-side value while it diverges from the audio. */
    ghost: number | undefined;
    range: KnobRange;
    /** The value's rounding, and what an arrow key adds. */
    step: number;
    resetValue: number;
    locked: boolean;
    /** Marks the knob's centre with a triangle above it. */
    detent?: boolean;
    className: string;
    /** What the knob sets, such as `Pan`. */
    name: string;
    title: string;
}) {
    const remoteLock = useControlLock(mixer, trackKey, id);
    const commit = (next: number, codeOnly: boolean) =>
        mixer.knobs.commit(trackKey, id, next, codeOnly);
    const gesture = useControlGesture({
        change: (next, codeOnly) =>
            mixer.knobs.change(trackKey, id, next, codeOnly),
        commit,
        control: id,
        ghost,
        label: `${label}: ${name}`,
        locked,
        mixer,
        peerLocked: remoteLock !== null,
        pointerValue: (e, press) => knobDragValue(e, press, range),
        reset: () => commit(resetValue, false),
        revert: () => {
            if (ghost !== undefined) {
                commit(value, true);
            }
        },
        scale: {
            max: range.max,
            min: range.min,
            page: (range.max - range.min) / 10,
            step,
        },
        trackKey,
        value,
    });

    const registerSvg = (el: SVGSVGElement | null) => {
        if (el) {
            mixer.meters.registerKnob(trackKey, id, el, range);
        } else {
            mixer.meters.unregisterKnob(trackKey, id);
        }
    };

    return (
        <div
            className={`vu-knob ${className}${locked ? ' vu-knob--locked' : ''}${
                remoteLock ? ' vu-knob--peer-locked' : ''
            }`}
            style={
                remoteLock
                    ? ({
                          '--lock-color': remoteLock.color,
                      } as React.CSSProperties)
                    : undefined
            }
            title={
                remoteLock
                    ? `${name} — being controlled by ${remoteLock.name}`
                    : title
            }
            {...gesture}
        >
            <KnobFace
                ref={locked ? registerSvg : undefined}
                value={value}
                ghost={ghost}
                range={range}
                detent={detent}
            />
        </div>
    );
}
