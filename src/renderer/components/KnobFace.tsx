import type { Ref } from 'react';
import {
    KNOB_CENTER,
    KNOB_RADIUS,
    KNOB_TRACK_ARC,
    type KnobRange,
    knobPointerTransform,
    knobValueArc,
} from '../mixer/knobPaint';

/** The drawing of a mixer knob, which `paintKnob` can move through `ref`. */
export function KnobFace({
    ref,
    value,
    ghost,
    range,
    detent,
}: {
    ref?: Ref<SVGSVGElement>;
    value: number;
    /** The code's value while it differs from what plays. */
    ghost: number | undefined;
    range: KnobRange;
    /** Marks the knob's centre with a triangle above it. */
    detent?: boolean;
}) {
    const top = detent ? -5 : 0;
    return (
        <svg ref={ref} viewBox={`0 ${top} 22 ${22 - top}`}>
            {detent && (
                <path d="M8 -5 L14 -5 L11 -1.5 Z" className="vu-knob-detent" />
            )}
            <path className="vu-knob-track" d={KNOB_TRACK_ARC} />
            {ghost !== undefined && (
                <line
                    className="vu-knob-ghost"
                    x1={KNOB_CENTER}
                    y1={KNOB_CENTER}
                    x2={KNOB_CENTER}
                    y2={KNOB_CENTER - KNOB_RADIUS + 1}
                    transform={knobPointerTransform(ghost, range)}
                />
            )}
            <path className="vu-knob-value" d={knobValueArc(value, range)} />
            <line
                className="vu-knob-pointer"
                x1={KNOB_CENTER}
                y1={KNOB_CENTER}
                x2={KNOB_CENTER}
                y2={KNOB_CENTER - KNOB_RADIUS + 1}
                transform={knobPointerTransform(value, range)}
            />
        </svg>
    );
}
