// @vitest-environment jsdom
import type { editor } from 'monaco-editor';
import { describe, expect, test, vi } from 'vitest';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import {
    ownedSlotSpans,
    SongSlotZones,
    songZonesFor,
    type SongZone,
} from '../SongSlotZones';

const PATCH = '/ws/live.sl';
const TEXT = `$setTempo(120)
bass: $saw('c2')
lead: $sine('c4')
`;

const state = (song: Partial<SongState>): SongState => ({
    ...STOPPED_SONG,
    owned: ['lead', 'bass'],
    patchPath: PATCH,
    status: 'playing',
    ...song,
});

/** An editor that keeps its zones, as `changeViewZones` leaves them. */
function fakeEditor() {
    const zones = new Map<string, editor.IViewZone>();
    let next = 0;
    const ed = {
        changeViewZones(
            change: (accessor: editor.IViewZoneChangeAccessor) => void,
        ) {
            change({
                addZone: (zone) => {
                    const id = String(next++);
                    zones.set(id, zone);
                    return id;
                },
                layoutZone: () => {},
                removeZone: (id) => void zones.delete(id),
            });
        },
    };
    const shown = () =>
        [...zones.values()].map(({ afterLineNumber, domNode }) => ({
            afterLineNumber,
            text: domNode.textContent,
        }));
    return {
        ed: ed as unknown as editor.IStandaloneCodeEditor,
        nodes: () => [...zones.values()].map(({ domNode }) => domNode),
        shown,
        zones,
    };
}

describe('songZonesFor', () => {
    test('one zone per owned slot the buffer has, in buffer order', () => {
        const zones = songZonesFor(
            TEXT,
            state({
                cue: {
                    at: 0,
                    bars: 8,
                    label: 'drop-a',
                    line: 2,
                    launch: false,
                },
                detached: ['lead'],
                owned: ['lead', 'pads', 'bass'],
            }),
            PATCH,
        );
        expect(zones).toEqual([
            { cue: 'drop-a', detached: false, line: 2, slot: 'bass' },
            { cue: 'drop-a', detached: true, line: 3, slot: 'lead' },
        ]);
    });

    test('a song of another patch shows nothing here', () => {
        expect(songZonesFor(TEXT, state({}), '/ws/other.sl')).toEqual([]);
        expect(songZonesFor(TEXT, state({}), null)).toEqual([]);
    });

    test('owned spans cover each slot’s text', () => {
        const spans = ownedSlotSpans(TEXT, state({ owned: ['bass'] }), PATCH);
        expect(spans.map(({ end, start }) => TEXT.slice(start, end))).toEqual([
            "bass: $saw('c2')",
        ]);
    });
});

describe('SongSlotZones', () => {
    const zone = (z: Partial<SongZone>): SongZone => ({
        cue: 'drop-a',
        detached: false,
        line: 2,
        slot: 'bass',
        ...z,
    });

    test('says what the song plays above each slot', () => {
        const { ed, shown } = fakeEditor();
        new SongSlotZones(ed, vi.fn()).show([
            zone({}),
            zone({ cue: null, line: 3, slot: 'lead' }),
        ]);
        expect(shown()).toEqual([
            { afterLineNumber: 1, text: '♪ Song plays drop-a' },
            { afterLineNumber: 2, text: '♪ Song plays this' },
        ]);
    });

    test('a detached slot offers to hand it back to the song', () => {
        const { ed, nodes, shown } = fakeEditor();
        const reattach = vi.fn();
        new SongSlotZones(ed, reattach).show([zone({ detached: true })]);
        expect(shown()).toEqual([
            {
                afterLineNumber: 1,
                text: '♪ Detached from the song ·Re-attach',
            },
        ]);
        nodes()[0].querySelector<HTMLElement>('.song-reattach')!.click();
        expect(reattach).toHaveBeenCalledWith('bass');
    });

    test('the same zones stay as they are, and dispose removes them', () => {
        const { ed, nodes, zones } = fakeEditor();
        const songZones = new SongSlotZones(ed, vi.fn());
        songZones.show([zone({})]);
        const [first] = nodes();
        songZones.show([zone({})]);
        expect(nodes()).toEqual([first]);
        songZones.show([zone({ cue: 'outro' })]);
        expect(nodes()[0]).not.toBe(first);
        songZones.dispose();
        expect(zones.size).toBe(0);
    });
});
