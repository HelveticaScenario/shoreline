import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ButtonView } from '../../app/controlBinding';
import {
    controlTooltip,
    jumpHandlers,
    unsyncedMessage,
    UnsyncedMarker,
} from './controlChrome';

interface ButtonControlProps {
    button: ButtonView;
    onChange: (callStart: number, pressed: boolean) => void;
    onJump: (offset: number) => void;
}

export function ButtonControl({
    button,
    onChange,
    onJump,
}: ButtonControlProps) {
    const [held, setHeld] = useState(false);
    const heldRef = useRef(false);
    // Optimistic toggle state so rapid clicks in a multiplayer session flip
    // immediately without waiting for the Host Yjs code round-trip.
    const [optimistic, setOptimistic] = useState<{
        base: boolean;
        value: boolean;
    } | null>(null);
    if (optimistic && optimistic.base !== button.value) {
        setOptimistic(null);
    }
    useEffect(() => {
        if (!optimistic) {
            return;
        }
        // Expire optimistic toggle if a session commit was rejected or no-op'd.
        const timer = setTimeout(() => setOptimistic(null), 1500);
        return () => clearTimeout(timer);
    }, [optimistic]);
    const toggleValue =
        optimistic && optimistic.base === button.value
            ? optimistic.value
            : button.value;

    const press = (pressed: boolean) => {
        heldRef.current = pressed;
        setHeld(pressed);
        onChange(button.callStart, pressed);
    };

    const releaseOnUnmount = useEffectEvent(() => {
        if (heldRef.current) {
            heldRef.current = false;
            onChange(button.callStart, false);
        }
    });
    useEffect(() => () => releaseOnUnmount(), []);

    const message = unsyncedMessage(button);
    const tooltip = controlTooltip(message);
    const jump = jumpHandlers(button.argsStart, onJump);
    const buttonClass = `button-control${button.songOwned ? ' song-owned' : ''}`;
    const title = (
        <span className="control-title">
            <span className="button-label">{button.label}</span>
            {message && <UnsyncedMarker message={message} />}
        </span>
    );

    if (button.mode === 'toggle') {
        return (
            <div className={buttonClass} {...jump}>
                <button
                    type="button"
                    aria-pressed={toggleValue}
                    aria-disabled={button.incomplete}
                    title={tooltip}
                    className={`button-input button-toggle${toggleValue ? ' active' : ''}`}
                    onClick={() => {
                        if (button.incomplete) {
                            return;
                        }
                        const next = !toggleValue;
                        setOptimistic({ base: button.value, value: next });
                        onChange(button.callStart, next);
                    }}
                >
                    {title}
                    <span className="button-led" />
                </button>
            </div>
        );
    }

    // Momentary gate: pointer down raises the backing signal; pointer
    // up/leave/cancel lowers it so gates can't stick. A gate not in the
    // running patch has no signal to raise and no literal to rewrite. Unusable
    // buttons are marked aria-disabled rather than disabled so hovering still
    // shows their tooltip (disabled buttons receive no mouse events).
    const live = button.moduleId !== null;
    return (
        <div className={buttonClass} {...jump}>
            <button
                type="button"
                aria-disabled={!live}
                title={tooltip}
                className={`button-input button-gate${held || button.liveValue ? ' active' : ''}`}
                onPointerDown={() => live && press(true)}
                onPointerUp={() => held && press(false)}
                onPointerLeave={() => held && press(false)}
                onPointerCancel={() => held && press(false)}
            >
                {title}
                <span className="button-led" />
            </button>
        </div>
    );
}
