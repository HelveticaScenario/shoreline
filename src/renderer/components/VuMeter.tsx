import React, { useEffect, useRef } from 'react';
import { OUT_PAN_RANGE } from '../../shared/dsl/controlRanges';
import {
    outGainToDb,
    type VuMeterDef,
    type VuMeterGhost,
} from '../../shared/dsl/vuMeterTypes';
import {
    METER_PAD_CSS,
    meterNormToDb,
    VU_CEIL_DB,
    VU_FLOOR_DB,
} from '../app/vuMeter';
import type { MixerController } from '../mixer/MixerController';
import { controlTooltip, jumpHandlers } from './controlPanel/controlChrome';
import type { KnobRange } from '../mixer/knobPaint';
import {
    type ControlScale,
    useControlGesture,
} from '../mixer/useControlGesture';
import { useControlLock } from '../mixer/useControlLock';
import { StripStateButton } from './StripStateButton';
import { Knob } from './VuKnob';
import { type SendBus, VuSendDials } from './VuSendDials';

const MS_BUTTON_HINT = '⌃/⌘-click: edit code only';

/** The fader's dB scale. Its floor is silence. */
const GAIN_SCALE: ControlScale = {
    max: VU_CEIL_DB,
    min: VU_FLOOR_DB,
    page: 6,
    step: 0.5,
};

/** The fader's level, to the nearest tenth of a dB. */
function gainText(db: number): string {
    return `${db <= GAIN_SCALE.min ? '-∞' : Number(db.toFixed(1))} dB`;
}

const PAN_RANGE: KnobRange = { ...OUT_PAN_RANGE, origin: 0 };

/** Map a pointer event on a meter's canvas to a dB position on its scale. */
function eventToDb(e: React.PointerEvent): number {
    const rect = e.currentTarget.getBoundingClientRect();
    const norm =
        (e.clientY - rect.top - METER_PAD_CSS) /
        Math.max(1, rect.height - METER_PAD_CSS * 2);
    return meterNormToDb(norm);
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

    const label = output.label ?? output.key;
    const gainRemoteLock = useControlLock(mixer, output.key, 'gain');
    const gainLocked = output.gain.moduleId === null;
    const faderEnabled = !gainLocked && !gainRemoteLock;
    const gainDb = outGainToDb(output.gain.value ?? 0);
    const fader = useControlGesture({
        change: (db, codeOnly) => mixer.gain.change(output.key, db, codeOnly),
        commit: (_db, codeOnly) => mixer.gain.commit(output.key, codeOnly),
        control: 'gain',
        label: `${label}: Gain`,
        locked: gainLocked,
        mixer,
        peerLocked: gainRemoteLock !== null,
        pointerValue: eventToDb,
        reset: () => mixer.gain.reset(output.key),
        revert: () => mixer.gain.revert(output.key),
        scale: GAIN_SCALE,
        setsOnPress: true,
        trackKey: output.key,
        value: gainDb,
        valueText: gainText(gainDb),
    });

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
                <span className="vu-meter-label">{label}</span>
            </div>
            {sendBuses && (
                <VuSendDials
                    trackKey={output.key}
                    label={label}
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
                            label={label}
                            className="vu-pan-knob"
                            value={output.pan.value ?? 0}
                            ghost={ghost?.pan}
                            range={PAN_RANGE}
                            step={0.1}
                            resetValue={0}
                            locked={output.pan.locked}
                            detent
                            name="Pan"
                            title={
                                output.pan.locked
                                    ? 'Pan (signal-controlled)'
                                    : `Pan ${output.pan.value} (drag; ⌃/⌘ drag: edit code only; right-click: center; ⌃/⌘ right-click: revert)`
                            }
                        />
                    )}
                    {output.muteModuleId != null && (
                        <>
                            <StripStateButton
                                mixer={mixer}
                                trackKey={output.key}
                                prop="mute"
                                pressed={output.mute}
                                codePressed={ghost?.mute ?? output.mute}
                                title={`${output.mute ? 'Unmute' : 'Mute'} (${MS_BUTTON_HINT})`}
                            >
                                {index}
                            </StripStateButton>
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
                                <StripStateButton
                                    mixer={mixer}
                                    trackKey={output.key}
                                    prop="solo"
                                    pressed={output.solo}
                                    codePressed={ghost?.solo ?? output.solo}
                                    title={`Solo (${MS_BUTTON_HINT})`}
                                >
                                    S
                                </StripStateButton>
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
                        aria-orientation="vertical"
                        {...fader}
                    />
                </div>
            </div>
        </div>
    );
}
