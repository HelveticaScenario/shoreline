import type { QueuedTrigger } from '@modular/core';
import { useAudition } from '../audition/auditionState';
import { clickTrigger } from '../audition/auditionActions';
import { setCueDragData } from '../song/songDrop';
import { launchPad, playsNode, type ScenePad } from './scenePadList';
import './ScenePads.css';

function Pad({
    name,
    position,
    lit,
    queued,
    playable,
    cueable,
    onLaunch,
}: {
    name: string;
    /** Its place in the strip, which names its digit key. */
    position: number;
    lit: boolean;
    queued: boolean;
    playable: boolean;
    /** Dragging it into a song script cues its scene. */
    cueable: boolean;
    onLaunch: (trigger: QueuedTrigger) => void;
}) {
    const key = position <= 9 ? String(position) : null;
    const title = playable
        ? `Play ${name} at the next bar (Shift: next beat)${key === null ? '' : ` · key ${key}`}`
        : `${name} is a save that never played`;
    return (
        <button
            className="scene-pad"
            data-lit={lit || undefined}
            data-queued={queued || undefined}
            aria-pressed={lit}
            disabled={!playable}
            title={title}
            draggable={cueable || undefined}
            onDragStart={
                cueable
                    ? (event) => setCueDragData(event.dataTransfer, name)
                    : undefined
            }
            onClick={(event) => onLaunch(clickTrigger(event))}
        >
            {key !== null && (
                <span className="scene-pad-key" aria-hidden>
                    {key}
                </span>
            )}
            <span className="scene-pad-name">{name}</span>
        </button>
    );
}

/**
 * The scene tags of `filePath`'s history as pads, after a Buffer pad that
 * returns to the buffer. The pad sounding is lit; one waiting for its bar
 * or beat pulses until it lands.
 */
export function ScenePads({
    filePath,
    pads,
}: {
    filePath: string;
    pads: readonly ScenePad[];
}) {
    const { queued, sounding } = useAudition();
    const launcher = (position: number) => (trigger: QueuedTrigger) =>
        launchPad(filePath, pads, position, trigger);
    return (
        <div className="scene-pads" role="group" aria-label="Scene pads">
            <Pad
                name="Buffer"
                position={0}
                lit={sounding === 'buffer'}
                queued={queued === 'buffer'}
                playable
                cueable={false}
                onLaunch={launcher(0)}
            />
            {pads.map((pad, index) => (
                <Pad
                    key={pad.name}
                    name={pad.name}
                    position={index + 1}
                    lit={playsNode(sounding, pad.nodeId)}
                    queued={playsNode(queued, pad.nodeId)}
                    playable={pad.nodeId !== null}
                    cueable
                    onLaunch={launcher(index + 1)}
                />
            ))}
        </div>
    );
}
