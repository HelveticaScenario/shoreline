import type { editor } from 'monaco-editor';
import { LineIndex } from '@shoreline/lang';
import { songSlotsOf } from '../../shared/song/songSlots';
import type { SongState } from '../../shared/song/songTypes';
import { createZoneDom } from '../inlinePanel/zoneHost';

/** A slot of the patch the song owns, as its zone shows it. */
export interface SongZone {
    slot: string;
    /** The 1-based line of the buffer the slot starts on. */
    line: number;
    /** The slot plays the user's version, not the song's. */
    detached: boolean;
    /** What the song plays in it, or null before its first cue. */
    cue: string | null;
}

/** Where a slot is in a buffer, by the song name its slot has. */
export interface SongSlotSpan {
    slot: string;
    start: number;
    end: number;
}

/** The spans of the slots of `text` the song owns while it plays `patchPath`. */
export function ownedSlotSpans(
    text: string,
    state: Pick<SongState, 'owned' | 'patchPath'>,
    patchPath: string | null,
): SongSlotSpan[] {
    if (patchPath === null || state.patchPath !== patchPath) {
        return [];
    }
    const slots = songSlotsOf(text);
    return state.owned.flatMap((slot) => {
        const found = slots.get(slot);
        return found
            ? [{ end: found.span.end, slot, start: found.span.start }]
            : [];
    });
}

/**
 * One zone per slot of `text` the song owns while it plays `patchPath`, in
 * buffer order. A slot the buffer lacks has none.
 */
export function songZonesFor(
    text: string,
    state: Pick<SongState, 'cue' | 'detached' | 'owned' | 'patchPath'>,
    patchPath: string | null,
): SongZone[] {
    const lines = new LineIndex(text);
    return ownedSlotSpans(text, state, patchPath)
        .sort((a, b) => a.start - b.start)
        .map(({ slot, start }) => ({
            cue: state.cue?.label ?? null,
            detached: state.detached.includes(slot),
            line: lines.positionAt(start).line + 1,
            slot,
        }));
}

const sameZones = (a: readonly SongZone[], b: readonly SongZone[]) =>
    a.length === b.length &&
    a.every(
        (zone, i) =>
            zone.slot === b[i].slot &&
            zone.line === b[i].line &&
            zone.detached === b[i].detached &&
            zone.cue === b[i].cue,
    );

/**
 * One-line view zones in the patch editor `ed`, one above each slot the
 * song owns: what the song plays there, or, for a slot a run of yours
 * detached, a button that hands it back to the song.
 */
export class SongSlotZones {
    private ids: string[] = [];
    private shown: readonly SongZone[] = [];

    constructor(
        private readonly ed: editor.IStandaloneCodeEditor,
        private readonly reattach: (slot: string) => void,
    ) {}

    /** Shows `zones`; zones already showing the same slots stay. */
    show(zones: readonly SongZone[]): void {
        if (sameZones(zones, this.shown)) {
            return;
        }
        this.shown = zones;
        this.ed.changeViewZones((accessor) => {
            this.ids.forEach((id) => accessor.removeZone(id));
            this.ids = zones.map((zone) =>
                accessor.addZone({
                    afterLineNumber: zone.line - 1,
                    domNode: this.zoneNode(zone),
                    heightInLines: 1,
                    suppressMouseDown: true,
                }),
            );
        });
    }

    dispose(): void {
        this.show([]);
    }

    private zoneNode(zone: SongZone): HTMLElement {
        const dom = createZoneDom('song-slot-zone');
        dom.dataset.detached = String(zone.detached);
        const text = document.createElement('span');
        if (!zone.detached) {
            text.textContent = zone.cue
                ? `♪ Song plays ${zone.cue}`
                : '♪ Song plays this';
            dom.append(text);
            return dom;
        }
        text.textContent = '♪ Detached from the song ·';
        const button = document.createElement('button');
        button.className = 'song-reattach';
        button.textContent = 'Re-attach';
        button.title = `Hand ${zone.slot} back to the song at the next bar`;
        button.addEventListener('click', () => this.reattach(zone.slot));
        dom.append(text, button);
        return dom;
    }
}
