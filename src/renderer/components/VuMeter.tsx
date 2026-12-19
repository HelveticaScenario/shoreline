import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { mixerControlLockId } from '../../shared/controlLockIds';
import { OUT_PAN_RANGE } from '../../shared/dsl/controlRanges';
import type { VuMeterDef, VuMeterGhost } from '../../shared/dsl/vuMeterTypes';
import { METER_PAD_CSS, meterNormToDb } from '../app/vuMeter';
import type { MixerController } from '../mixer/MixerController';
import {
    getRemoteControlLock,
    getSessionBridgeState,
    subscribeSessionBridge,
} from '../session/sessionBridge';
import {
    controlTooltip,
    isJumpGesture,
    jumpHandlers,
} from './controlPanel/controlChrome';
import type { KnobRange } from '../mixer/knobPaint';
import { Knob } from './VuKnob';
import { type SendBus, VuSendDials } from './VuSendDials';

/**
 * A Ctrl/Cmd gesture on a control edits the DSL source only, leaving the
 * running audio untouched until the next patch update; the control then
 * shows a ghost of the code-side value. On macOS Ctrl+click arrives as a
 * contextmenu event, so the buttons detect the code-only gesture on that path
 * too. On a strip's name the same gesture jumps to its label.
 */
const isCodeOnly = isJumpGesture;

const MS_BUTTON_HINT = '⌃/⌘-click: edit code only';

const PAN_RANGE: KnobRange = { ...OUT_PAN_RANGE, origin: 0 };

/** Map a pointer event on a meter's canvas to a dB position on its scale. */
function eventToDb(e: React.PointerEvent<HTMLCanvasElement>): number {
    const rect = e.currentTarget.getBoundingClientRect();
    const norm =
        (e.clientY - rect.top - METER_PAD_CSS) /
        Math.max(1, rect.height - METER_PAD_CSS * 2);
    return meterNormToDb(norm);
}

/**
 * A track's mute or solo button. The outer ring shows the code's state and
 * the inner core the audio's; they differ only while a code-only edit awaits
 * a patch update.
 */
function StateButton({
    mixer,
    trackKey,
    prop,
    pressed,
    codePressed,
    title,
    children,
}: {
    mixer: MixerController;
    trackKey: string;
    prop: 'mute' | 'solo';
    pressed: boolean;
    codePressed: boolean;
    title: string;
    children: React.ReactNode;
}) {
    return (
        <button
            className={`vu-btn vu-btn-${prop}`}
            aria-pressed={pressed}
            data-code-pressed={codePressed}
            title={title}
            onClick={(e) => mixer.tracks.toggle(trackKey, prop, isCodeOnly(e))}
            onContextMenu={(e) => {
                if (e.ctrlKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    mixer.tracks.toggle(trackKey, prop, true);
                }
            }}
        >
            <span className="vu-btn-inner">{children}</span>
        </button>
    );
}

interface VuMeterProps {
    mixer: MixerController;
    output: VuMeterDef;
    /** Code-side values diverging from the audio for this meter. */
    ghost: VuMeterGhost | undefined;
    /** Shown on the activator button: a track's number, a bus's letter. */
    index: number | string;
    /** True when mute/solo state leaves this output inaudible. */
    suppressed: boolean;
    /** For a group's strip: whether its members are hidden, and the toggle. */
    fold?: { folded: boolean; onToggle: () => void };
    showReadout: boolean;
    showPan: boolean;
    /** The buses every track's send dials follow, or null to show none. */
    sendBuses: SendBus[] | null;
    /** Ctrl/Cmd-click on the strip's name: move the cursor to its label. */
    onJump: (key: string) => void;
}

export function VuMeter({
    mixer,
    output,
    ghost,
    index,
    suppressed,
    fold,
    showReadout,
    showPan,
    sendBuses,
    onJump,
}: VuMeterProps) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    /** Non-null while a fader drag is live; the modifier state is sampled
     *  once at pointerdown and holds for the whole drag. */
    const faderDragRef = useRef<{ codeOnly: boolean } | null>(null);

    // Size the backing store to device pixels and keep it matched while the
    // panel is resized. Reassigning canvas.width clears the canvas, so only
    // touch it on a real change, and ask for an immediate redraw after —
    // the RAF loop only repaints while the clock runs. Registration comes
    // first so the mount-time redraw finds the canvas and paints the panel
    // as soon as it opens.
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) {
            return;
        }
        mixer.meters.registerCanvas(
            output.key,
            canvas,
            output.moduleId,
            output.channels,
        );
        const resize = () => {
            const dpr = window.devicePixelRatio || 1;
            const rect = canvas.getBoundingClientRect();
            const width = Math.max(1, Math.round(rect.width * dpr));
            const height = Math.max(1, Math.round(rect.height * dpr));
            if (canvas.width === width && canvas.height === height) {
                return;
            }
            canvas.width = width;
            canvas.height = height;
            mixer.meters.redraw(output.key);
        };
        resize();
        // First paint regardless of whether the default backing-store size
        // happened to match.
        mixer.meters.redraw(output.key);
        const observer = new ResizeObserver(resize);
        observer.observe(canvas);
        return () => {
            observer.disconnect();
            mixer.meters.unregisterCanvas(output.key);
        };
    }, [mixer, output.key, output.moduleId, output.channels]);

    const { snapshot: sessionSnapshot } = useSyncExternalStore(
        subscribeSessionBridge,
        getSessionBridgeState,
    );
    const sessionBufferPath = mixer.edits.getSessionBufferPath();
    const gainRemoteLock = getRemoteControlLock(
        sessionSnapshot,
        sessionBufferPath,
        mixerControlLockId(output.key, 'gain'),
    );
    const panRemoteLock = getRemoteControlLock(
        sessionSnapshot,
        sessionBufferPath,
        mixerControlLockId(output.key, 'pan'),
    );

    const faderEnabled = output.gain.moduleId !== null && !gainRemoteLock;

    const handleFaderDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
        // Right presses belong to the contextmenu (reset/revert) gesture.
        if (!faderEnabled || e.button !== 0) {
            return;
        }
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const codeOnly = isCodeOnly(e);
        faderDragRef.current = { codeOnly };
        if (!codeOnly) {
            mixer.edits.setControlLock(output.key, 'gain', true);
        }
        mixer.gain.change(output.key, eventToDb(e), codeOnly);
    };

    const handleFaderMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
        const drag = faderDragRef.current;
        if (drag && !gainRemoteLock) {
            mixer.gain.change(output.key, eventToDb(e), drag.codeOnly);
        }
    };

    // Also bound to pointercancel/lostpointercapture: a drag that loses its
    // capture must end here, or button-less hover moves keep rewriting the
    // gain and the final value never flushes to the source. Re-entry after
    // a normal pointerup is a no-op (the drag ref is already null).
    const handleFaderUp = () => {
        const drag = faderDragRef.current;
        if (drag) {
            faderDragRef.current = null;
            if (!gainRemoteLock) {
                mixer.gain.commit(output.key, drag.codeOnly);
            }
            if (!drag.codeOnly) {
                mixer.edits.setControlLock(output.key, 'gain', false);
            }
        }
    };

    const readoutRef = (el: HTMLButtonElement | null) => {
        if (el) {
            mixer.meters.registerReadout(output.key, el);
        } else {
            mixer.meters.unregisterReadout(output.key);
        }
    };

    const channelBadge =
        output.channels === 2
            ? `ch ${output.baseChannel}–${output.baseChannel + 1}`
            : `ch ${output.baseChannel}`;

    const title = output.main
        ? 'End of chain'
        : `${output.key} (${channelBadge})`;

    return (
        <div
            className={`vu-meter${suppressed ? ' vu-meter--suppressed' : ''}${
                output.main ? ' vu-meter--main' : ''
            }`}
            data-vu-key={output.key}
            title={title}
        >
            <div
                className="vu-meter-header"
                {...(!output.main && {
                    ...jumpHandlers(output.key, onJump),
                    title: controlTooltip(title),
                })}
            >
                {fold && (
                    <button
                        className="vu-group-fold"
                        aria-expanded={!fold.folded}
                        title={fold.folded ? 'Show tracks' : 'Hide tracks'}
                        onClick={fold.onToggle}
                    >
                        {fold.folded ? '▸' : '▾'}
                    </button>
                )}
                <span className="vu-meter-label">
                    {output.label ?? output.key}
                </span>
            </div>
            {sendBuses && (
                <VuSendDials
                    trackKey={output.key}
                    buses={sendBuses}
                    sends={output.sends}
                    ghost={ghost}
                    mixer={mixer}
                />
            )}
            <div className="vu-meter-body">
                <div className="vu-meter-controls">
                    {showReadout && (
                        <button
                            ref={readoutRef}
                            className="vu-peak-readout"
                            title="Highest peak since reset, red above 0 dB (click to reset)"
                            onClick={() => mixer.meters.resetPeak(output.key)}
                        >
                            -∞
                        </button>
                    )}
                    <div className="vu-meter-controls-spacer" />
                    {showPan && output.pan && (
                        // Remounted when its lock changes, which drops what
                        // the meter loop painted onto it.
                        <Knob
                            key={`pan:${output.pan.locked}`}
                            mixer={mixer}
                            trackKey={output.key}
                            id="pan"
                            className="vu-pan-knob"
                            value={output.pan.value ?? 0}
                            ghost={ghost?.pan}
                            range={PAN_RANGE}
                            step={0.1}
                            resetValue={0}
                            locked={output.pan.locked}
                            remoteLock={panRemoteLock}
                            detent
                            title={
                                panRemoteLock
                                    ? `Pan — being controlled by ${panRemoteLock.name}`
                                    : output.pan.locked
                                      ? 'Pan (signal-controlled)'
                                      : `Pan ${output.pan.value} (drag; ⌃/⌘ drag: edit code only; right-click: center; ⌃/⌘ right-click: revert)`
                            }
                        />
                    )}
                    {output.muteModuleId != null && (
                        <>
                            <StateButton
                                mixer={mixer}
                                trackKey={output.key}
                                prop="mute"
                                pressed={output.mute}
                                codePressed={ghost?.mute ?? output.mute}
                                title={`${output.mute ? 'Unmute' : 'Mute'} (${MS_BUTTON_HINT})`}
                            >
                                {index}
                            </StateButton>
                            {output.isBus ? (
                                // A bus has no solo; the gap keeps its
                                // activator level with the tracks'.
                                <div
                                    className="vu-btn vu-btn-gap"
                                    aria-hidden="true"
                                >
                                    <span className="vu-btn-inner">S</span>
                                </div>
                            ) : (
                                <StateButton
                                    mixer={mixer}
                                    trackKey={output.key}
                                    prop="solo"
                                    pressed={output.solo}
                                    codePressed={ghost?.solo ?? output.solo}
                                    title={`Solo (${MS_BUTTON_HINT})`}
                                >
                                    S
                                </StateButton>
                            )}
                        </>
                    )}
                </div>
                <div className="vu-meter-canvas-wrap">
                    <canvas
                        ref={canvasRef}
                        className={`vu-meter-canvas${
                            faderEnabled ? ' vu-meter-canvas--fader' : ''
                        }${output.gain.locked ? ' vu-meter-canvas--locked' : ''}${
                            gainRemoteLock
                                ? ' vu-meter-canvas--peer-locked'
                                : ''
                        }`}
                        style={
                            gainRemoteLock
                                ? ({
                                      '--lock-color': gainRemoteLock.color,
                                  } as React.CSSProperties)
                                : undefined
                        }
                        title={
                            gainRemoteLock
                                ? `Gain — being controlled by ${gainRemoteLock.name}`
                                : output.gain.locked
                                  ? 'Gain (signal-controlled)'
                                  : faderEnabled
                                    ? 'Gain (drag; ⌃/⌘ drag: edit code only; right-click: reset; ⌃/⌘ right-click: revert)'
                                    : undefined
                        }
                        onPointerDown={handleFaderDown}
                        onPointerMove={handleFaderMove}
                        onPointerUp={handleFaderUp}
                        onPointerCancel={handleFaderUp}
                        onLostPointerCapture={handleFaderUp}
                        onContextMenu={
                            faderEnabled
                                ? (e) => {
                                      e.preventDefault();
                                      if (isCodeOnly(e)) {
                                          mixer.gain.revert(output.key);
                                      } else {
                                          mixer.gain.reset(output.key);
                                      }
                                  }
                                : undefined
                        }
                    />
                </div>
            </div>
        </div>
    );
}
