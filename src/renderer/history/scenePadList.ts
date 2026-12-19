import type { QueuedTrigger } from '@modular/core';
import type { HistoryRow, HistoryView } from '../../shared/historyTypes';
import { auditionNode, backToBuffer } from '../audition/auditionActions';
import type { AuditionPlay } from '../audition/auditionState';
import { formatTime } from '../../shared/historyFormat';

/**
 * The update `row` plays when auditioned: an update itself, or the update a
 * save kept; null for a save that never played (a stash, broken or unrun
 * text).
 */
export function playableNodeId(row: HistoryRow): string | null {
    return row.kind === 'update' ? row.id : (row.update ?? null);
}

/** What the transport shows while `row` is auditioned: its scene, else its time. */
export function auditionLabel(row: HistoryRow): string {
    return row.scenes[0] ?? formatTime(row.ts);
}

/** One scene tag, launched as a pad. */
export interface ScenePad {
    name: string;
    /** The update it plays; null when its save never played. */
    nodeId: string | null;
}

const byName = new Intl.Collator(undefined, { numeric: true });

/** Every scene of `view` as a pad, ordered by name with numbers read as numbers. */
export function scenePads(view: HistoryView | null): ScenePad[] {
    return (view?.rows ?? [])
        .flatMap((row) =>
            row.scenes.map((name) => ({ name, nodeId: playableNodeId(row) })),
        )
        .sort((a, b) => byName.compare(a.name, b.name));
}

/** Whether `play` is node `nodeId` auditioned. */
export const playsNode = (
    play: AuditionPlay | null,
    nodeId: string | null,
): boolean =>
    nodeId !== null &&
    play !== null &&
    play !== 'buffer' &&
    play.nodeId === nodeId;

/** The pad digit key `code` launches: 0 for the Buffer pad, 1–9 for the
 *  first nine scene pads; null for any other key. */
export function padDigit(code: string): number | null {
    const match = /^(?:Digit|Numpad)([0-9])$/.exec(code);
    return match ? Number(match[1]) : null;
}

/**
 * Launches pad `position` at `trigger`: 0 the Buffer pad, then the scene
 * pads in order from 1. False when no playable pad is there.
 */
export function launchPad(
    filePath: string,
    pads: readonly ScenePad[],
    position: number,
    trigger: QueuedTrigger,
): boolean {
    if (position === 0) {
        backToBuffer(trigger);
        return true;
    }
    const pad = pads[position - 1];
    if (!pad || pad.nodeId === null) {
        return false;
    }
    auditionNode({ filePath, label: pad.name, nodeId: pad.nodeId }, trigger);
    return true;
}
