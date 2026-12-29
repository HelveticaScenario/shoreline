import { useLayoutEffect, useRef, useState } from 'react';
import { useMixerSnapshot } from '../mixer/mixerStore';
import { GroupedStrips } from './GroupedStrips';
import { type MixerPanelProps, useMixerPanel } from './useMixerPanel';
import { VuMeter } from './VuMeter';
import { SEND_ROW_HEIGHT, SENDS_PER_ROW } from './VuSendDials';
import './mixerPanel.css';
import './mixerStrip.css';
import './VuMeterPanel.css';

/** Strip height at which the pan knob appears. */
const PAN_MIN_HEIGHT = 160;
/** Strip height at which the peak-readout pill appears. */
const READOUT_MIN_HEIGHT = 190;
/** Panel height left for a strip's pan, mute and solo once its send dials
 *  are shown; each row of dials needs this plus a row's height, so the
 *  sends give way before the pan knob does. */
const SENDS_MIN_HEIGHT = 150;

/** The letter a bus shows on its activator: A, B, … Z, AA, AB, … */
function busLetter(index: number): string {
    const letter = String.fromCharCode(65 + (index % 26));
    return index < 26 ? letter : busLetter(Math.floor(index / 26) - 1) + letter;
}

export function VuMeterPanel({ mixer, onHistory, onJump }: MixerPanelProps) {
    const { outputs, ghosts, gates } = useMixerSnapshot(mixer.store);
    const channelOutputs = outputs.filter((o) => !o.main);
    const trackOutputs = channelOutputs.filter((o) => !o.isBus);
    const busOutputs = channelOutputs.filter((o) => o.isBus);
    const mainOutput = outputs.find((o) => o.main) ?? null;
    const panelRef = useRef<HTMLDivElement>(null);
    const { jumpClass, onPointerMove } = useMixerPanel(panelRef, {
        mixer,
        onHistory,
    });
    // A resize re-renders the strips only when it crosses a threshold.
    const [showPan, setShowPan] = useState(false);
    const [showReadout, setShowReadout] = useState(false);
    /** How many rows of send dials fit above a strip that shows its pan. */
    const [sendRowsFit, setSendRowsFit] = useState(0);
    // Measured before the first paint, so the strips open with their knobs.
    useLayoutEffect(() => {
        const panel = panelRef.current;
        if (!panel) return;
        const fit = (height: number) => {
            setShowPan(height >= PAN_MIN_HEIGHT);
            setShowReadout(height >= READOUT_MIN_HEIGHT);
            setSendRowsFit(
                Math.max(
                    0,
                    Math.floor((height - SENDS_MIN_HEIGHT) / SEND_ROW_HEIGHT),
                ),
            );
        };
        fit(panel.getBoundingClientRect().height);
        const observer = new ResizeObserver(([entry]) =>
            fit(entry.borderBoxSize[0].blockSize),
        );
        observer.observe(panel);
        return () => observer.disconnect();
    }, []);

    // The sends show whole or not at all, like a DAW mixer's send section.
    const allSendBuses = busOutputs.map((o, i) => ({
        key: o.key,
        label: o.label ?? o.key,
        letter: busLetter(i),
    }));
    const sendBuses =
        allSendBuses.length > 0 &&
        Math.ceil(allSendBuses.length / SENDS_PER_ROW) <= sendRowsFit
            ? allSendBuses
            : null;

    const meterProps = { mixer, onJump, sendBuses, showPan, showReadout };

    return (
        <div
            ref={panelRef}
            className={`mixer-panel vu-meter-panel ${jumpClass}`}
            onPointerMove={onPointerMove}
        >
            <div className="mixer-panel-scroll">
                {channelOutputs.length === 0 ? (
                    <div className="mixer-panel-empty">
                        no tracks — label a line to hear it: lead: $saw('c3')
                    </div>
                ) : (
                    <GroupedStrips
                        store={mixer.store}
                        strips={trackOutputs}
                        renderStrip={(output, place) => (
                            <VuMeter
                                key={output.key}
                                output={output}
                                ghost={ghosts.get(output.key)}
                                {...place}
                                {...meterProps}
                            />
                        )}
                    />
                )}
            </div>
            {busOutputs.length > 0 && (
                <div className="vu-meter-buses">
                    {busOutputs.map((output, i) => (
                        <VuMeter
                            key={output.key}
                            output={output}
                            ghost={ghosts.get(output.key)}
                            index={busLetter(i)}
                            suppressed={gates.get(output.key) === false}
                            {...meterProps}
                        />
                    ))}
                </div>
            )}
            {mainOutput && (
                <VuMeter
                    key={mainOutput.key}
                    output={mainOutput}
                    ghost={ghosts.get(mainOutput.key)}
                    index={0}
                    suppressed={false}
                    {...meterProps}
                />
            )}
        </div>
    );
}
