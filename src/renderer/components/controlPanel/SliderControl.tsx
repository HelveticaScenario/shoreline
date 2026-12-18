import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { SliderView } from '../../app/controlBinding';
import type { ChangePhase } from '../../inlinePanel/gestures';
import {
    positionToVolts,
    sliderPositionCount,
    voltsToPosition,
} from '../../app/sliderPositions';
import { voltsToHz, voltsToNoteName } from '../../../shared/dsl/sliderUnits';
import {
    controlTooltip,
    jumpHandlers,
    unsyncedMessage,
    UnsyncedMarker,
} from './controlChrome';

interface SliderControlProps {
    slider: SliderView;
    onChange: (callStart: number, newValue: number, phase: ChangePhase) => void;
    onJump: (offset: number) => void;
}

export function SliderControl({
    slider,
    onChange,
    onJump,
}: SliderControlProps) {
    const [localValue, setLocalValue] = useState(slider.value);

    // Sync local state when slider definition changes (e.g., re-execution)
    const [prevValue, setPrevValue] = useState(slider.value);
    if (slider.value !== prevValue) {
        setLocalValue(slider.value);
        setPrevValue(slider.value);
    }

    /** The value set since the last commit, while there is one. */
    const uncommitted = useRef<number | null>(null);
    const windowReleaseCleanup = useRef<(() => void) | null>(null);

    // A press or key that set no value commits nothing.
    const commit = () => {
        windowReleaseCleanup.current?.();
        windowReleaseCleanup.current = null;
        const value = uncommitted.current;
        uncommitted.current = null;
        if (value !== null) {
            onChange(slider.callStart, value, 'commit');
        }
    };

    const commitOnGlobalRelease = useEffectEvent(commit);

    const handlePointerDown = (e: React.PointerEvent<HTMLInputElement>) => {
        commit();
        try {
            e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
            // Synthetic or non-capturable pointer events fall back to window listeners.
        }
        const onUp = () => commitOnGlobalRelease();
        window.addEventListener('pointerup', onUp, { once: true });
        window.addEventListener('pointercancel', onUp, { once: true });
        windowReleaseCleanup.current = () => {
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
        };
    };

    const handleInput = (e: React.ChangeEvent<HTMLInputElement>) => {
        const newValue = positionToVolts(
            parseInt(e.currentTarget.value, 10),
            slider,
        );
        setLocalValue(newValue);
        uncommitted.current = newValue;
        onChange(slider.callStart, newValue, 'move');
    };

    const commitOnUnmount = useEffectEvent(commit);
    useEffect(() => () => commitOnUnmount(), []);

    const formatValue = (v: number): string => {
        if (slider.unit === 'hz') {
            return `${Number(voltsToHz(v).toPrecision(4))} Hz`;
        }
        if (slider.unit === 'note') {
            return voltsToNoteName(v);
        }
        return Number(v.toPrecision(4)).toString();
    };

    const message = unsyncedMessage(slider);

    return (
        <div
            className={`slider-control${slider.incomplete ? ' incomplete' : ''}`}
            title={controlTooltip(message)}
            {...jumpHandlers(slider.argsStart, onJump)}
        >
            <div className="slider-header">
                <span className="control-title">
                    <span className="slider-label">{slider.label}</span>
                    {message && <UnsyncedMarker message={message} />}
                </span>
                <span className="slider-value">{formatValue(localValue)}</span>
            </div>
            <input
                type="range"
                className="slider-input"
                min={0}
                max={sliderPositionCount(slider)}
                step={1}
                value={voltsToPosition(localValue, slider)}
                disabled={slider.incomplete}
                onChange={handleInput}
                onPointerDown={handlePointerDown}
                onPointerUp={commit}
                onPointerCancel={commit}
                onLostPointerCapture={commit}
                onKeyUp={commit}
                onBlur={commit}
            />
            <div className="slider-range">
                <span>{formatValue(slider.min)}</span>
                <span>{formatValue(slider.max)}</span>
            </div>
        </div>
    );
}
