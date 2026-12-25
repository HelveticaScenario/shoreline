// @vitest-environment jsdom

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../monaco/slotDiffHighlights.css', () => ({}));
vi.mock('../../app/moduleSchemasStore', () => ({ useModuleSchemas: () => [] }));

import { mount, unmount } from '../../__tests__/mount';
import {
    beginSlotRun,
    type PendingSlotRun,
    clearSlotRunState,
    recordSlotRun,
    renameSlotRunBuffer,
    syncCommittedControlIntent,
} from '../../app/slotRunState';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../session/sessionBridge';
import type { SessionPeer } from '../../../shared/sessionTypes';
import { layoutEditor, monaco } from '../monaco/__tests__/layoutEditor';
import { useSlotDiffHighlights } from './useSlotDiffHighlights';

const SONG = '/song.sl';
const PASS_MS = 100;
const solo = getSessionBridgeState().snapshot;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    unmount();
    clearSlotRunState();
    setSessionSnapshot(solo);
    vi.useRealTimers();
});

const wait = (ms = PASS_MS) => act(() => void vi.advanceTimersByTime(ms));
const begin = (source: string) =>
    beginSlotRun({ bufferId: SONG, source, sourceId: SONG });
const land = (run: string | PendingSlotRun) =>
    act(() => recordSlotRun(typeof run === 'string' ? begin(run) : run));

/** An editor that shows `live` of a song of which `playing` plays. */
function songEditor(playing: string, live: string, caretLine = 1) {
    const song = layoutEditor(live, SONG);
    song.moveCaret(caretLine);
    function Highlights() {
        useSlotDiffHighlights({ editor: song.editor, monaco });
        return null;
    }
    mount(<Highlights />);
    land(playing);
    wait();
    return song;
}

/** The offset of the end of `code` in the text of `song`. */
const endOf = (song: ReturnType<typeof layoutEditor>, code: string) =>
    song.text().indexOf(code) + code.length;

/** Moves the slider of track `s`, which writes its value in what plays. */
const moveSlider = (value: number) =>
    act(() =>
        syncCommittedControlIntent(SONG, {
            bufferPath: SONG,
            group: ['s'],
            kind: 'slider',
            label: 'x',
            value,
        }),
    );

const ANA: SessionPeer = {
    color: '#fff',
    id: 'ana',
    name: 'Ana',
    role: 'guest',
};

/** Tells the window that it shares `/song.sl` with `peers`, who claim edits. */
const share = (peers: SessionPeer[], owners: Record<string, string> = {}) =>
    act(() =>
        setSessionSnapshot({
            ...solo,
            claims: {
                'song.sl': Object.fromEntries(
                    Object.entries(owners).map(([slotId, peerId]) => [
                        slotId,
                        { peerId, slotId },
                    ]),
                ),
            },
            peers,
            role: 'host',
            selfId: 'me',
            status: 'connected',
            workspaceRoot: '/',
        }),
    );

describe('what plays', () => {
    it('clears the marks once nothing does', () => {
        const song = songEditor('a: $saw(1)\nb: 1', 'a: $saw(5)');
        expect(song.shown()).toBe('a: $saw([5 ← 1])\n~ b: 1');
        act(clearSlotRunState);
        wait();
        expect(song.shown()).toBe('a: $saw(5)');
    });

    it('is marked in its own buffer alone, whatever that is called', () => {
        const song = songEditor('a: $saw(1)\nb: 1', 'a: $saw(5)');
        const marked = song.shown();
        song.open('a: $saw(5)', '/other.sl');
        expect(song.shown()).toBe('a: $saw(5)');
        song.open('a: $saw(5)', SONG);
        expect(song.shown()).toBe(marked);
        act(() => renameSlotRunBuffer(SONG, '/renamed.sl'));
        song.open('a: $saw(5)', '/renamed.sl');
        wait();
        expect(song.shown()).toBe(marked);
    });

    it('is what played before while a run waits for its bar', () => {
        const song = songEditor(
            "s: $sine($slider('x', 1, 0, 5))\na: $saw(1)",
            "s: $sine($slider('x', 1, 0, 5))\na: $saw(5)",
        );
        const asked = song.text();
        const run = begin(asked);
        wait();
        expect(song.shown()).toBe(asked.replace('$saw(5', '$saw([5 ← 1]'));

        const at = endOf(song, "'x', ");
        song.edit([{ at, end: at + 1, text: '2' }]);
        moveSlider(2);
        wait();
        expect(song.shown()).toBe(
            song.text().replace('$saw(5', '$saw([5 ← 1]'),
        );

        land(run);
        wait();
        expect(song.shown()).toBe(song.text());
    });

    it('is marked by whose edit it is, as claims and peers come and go', () => {
        const song = songEditor(
            'a: $saw(1)\nb: $saw(2)',
            'a: $saw(5)\nb: $saw(6)',
        );
        expect(song.groups()).toEqual({ 5: 'self', 6: 'self' });
        share([ANA]);
        wait();
        expect(song.groups()).toEqual({ 5: 'unclaimed', 6: 'unclaimed' });
        share([ANA], { 'track:a::saw.0': 'me', 'track:b::saw.0': 'ana' });
        wait();
        expect(song.groups()).toEqual({ 5: 'self', 6: 'other' });
        share([], { 'track:a::saw.0': 'me', 'track:b::saw.0': 'ana' });
        wait();
        expect(song.groups()).toEqual({ 5: 'self', 6: 'orphaned' });
    });

    it('is the edit of the user in a buffer that the session does not share', () => {
        const song = songEditor('a: $saw(1)', 'a: $saw(5)');
        act(() =>
            setSessionSnapshot({
                ...getSessionBridgeState().snapshot,
                role: 'host',
                selfId: 'me',
                status: 'connected',
                workspaceRoot: '/elsewhere',
            }),
        );
        wait();
        expect(song.groups()).toEqual({ 5: 'self' });
    });
});

describe('a pass', () => {
    it('comes while typing goes on', () => {
        const song = songEditor('a: $saw(1)\nb: 1', 'a: $saw(1)\nb: 1');
        const at = endOf(song, '$saw(');
        song.type(at, '2', at + 1);
        for (let i = 0; i < 4; i++) {
            wait(PASS_MS / 2);
            song.type(song.text().length, '1');
        }
        expect(song.shown()).toContain('$saw([2 ← 1])');
    });

    it('comes while a control of what plays moves', () => {
        const source = "s: $sine($slider('x', 1, 0, 5))\na: $saw(1)";
        const song = songEditor(source, source);
        const at = endOf(song, '$saw(');
        song.type(at, '2', at + 1);
        for (let i = 0; i < 4; i++) {
            wait(PASS_MS / 2);
            moveSlider(2 + i / 10);
        }
        expect(song.shown()).toContain('$saw([2 ← 1])');
    });

    it('comes only after a change', () => {
        songEditor('a: $saw(1)', 'a: $saw(5)');
        expect(vi.getTimerCount()).toBe(1); // The flash of the run fades.
        wait(2000);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('leaves nothing behind once the editor closes or shows another text', () => {
        const song = songEditor('a: $saw(1)\nb: 1', 'a: $saw(5)');
        expect(song.leftovers()).toMatchObject({ zones: 1 });
        song.type(0, ' ');
        song.open('c: 1', '/other.sl');
        wait();
        expect(song.leftovers()).toMatchObject({ decorations: 0, zones: 0 });

        song.open('a: $saw(5)', SONG);
        song.type(0, ' ');
        act(() => unmount());
        expect(song.leftovers()).toEqual({
            decorations: 0,
            listeners: 0,
            zones: 0,
        });
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('a line for a deleted statement', () => {
    const PLAYING = 'a: $saw(1)\nb: $saw(2)\nkick: $saw(3)\n';
    const LIVE = 'a: $saw(1)\nkick: $saw(3)\n';

    it('goes below a line that is typed above it, before it is drawn', () => {
        const song = songEditor(PLAYING, LIVE);
        expect(song.shown()).toBe('a: $saw(1)\n~ b: $saw(2)\nkick: $saw(3)\n');
        song.type(endOf(song, 'a: $saw(1)'), '\n');
        expect(song.rowOf()).toBe(1);
        expect(song.shown()).toBe(
            'a: $saw(1)\n\n~ b: $saw(2)\nkick: $saw(3)\n',
        );
        wait();
        expect(song.rowOf()).toBe(1);
    });

    it.each([0, 1])('stays above the line typed on, from row %i', (row) => {
        const song = songEditor(PLAYING, LIVE, 2);
        song.scrollTo(row);
        const typedOn = song.rowOf();
        const at = endOf(song, 'kic');
        song.type(at, '', at + 1);
        wait();
        expect(song.shown()).toBe(
            'a: $saw(1)\n~ b: $saw(2)\n[kic: $saw(3)]\n~ kick: $saw(3)\n',
        );
        expect(song.rowOf()).toBe(typedOn);
        song.type(at, 'k');
        wait();
        expect(song.rowOf()).toBe(typedOn);
    });

    it('leaves the line typed on in place when it goes from above', () => {
        const head = 'const x = 1\nconst y = 2\n';
        const song = songEditor(head + PLAYING, `${head}${LIVE}\n`, 6);
        song.scrollTo(1);
        const typedOn = song.rowOf();
        song.type(song.text().length, 'b: $saw(2)');
        wait();
        expect(song.shown()).toBe(song.text());
        expect(song.rowOf()).toBe(typedOn);
    });

    it('is between the same statements after an edit moves them', () => {
        const song = songEditor(PLAYING, `\n${LIVE}`, 4);
        const end = endOf(song, 'a: $saw(1)');
        song.edit([
            { at: 0, end: 1, text: '' },
            { at: end, text: '\n  .x(1)' },
        ]);
        wait();
        expect(song.shown()).toBe(
            'a: $saw(1)\n  [.x(1)]\n~ b: $saw(2)\nkick: $saw(3)\n',
        );
    });
});

describe('a statement that does not parse', () => {
    const PLAYING = 'a: $saw(1)\nb: $sine(2)\n';

    it('keeps its marks, which move with the text', () => {
        const song = songEditor(PLAYING, 'a: $saw(5)\nb: $sine(2)\n');
        song.type(endOf(song, 'a: $saw(5)'), '.');
        wait();
        expect(song.shown()).toBe('a: $saw([5 ← 1]).\nb: $sine(2)\n');
        song.edit([{ at: 0, text: '// one\n' }]);
        song.type(endOf(song, '(5).'), 'l');
        wait();
        expect(song.shown()).toBe(
            '// one\na: $saw([5 ← 1])[.l]\nb: $sine(2)\n',
        );
    });

    it('keeps its own marks alone beside another', () => {
        const song = songEditor(PLAYING, 'a: $saw(5)\nb: $sine(6)\n');
        song.type(endOf(song, 'a: $saw(5)'), '.');
        song.type(endOf(song, 'b: $sine(6)'), '.');
        wait();
        expect(song.shown()).toBe('a: $saw([5 ← 1]).\nb: $sine([6 ← 2]).\n');
        song.edit([{ at: 0, end: endOf(song, '(5).\n'), text: '' }]);
        wait();
        expect(song.shown()).toBe('~ a: $saw(1)\nb: $sine([6 ← 2]).\n');
    });

    it('keeps them over a move of its control and an update of others', () => {
        const slider = "s: $sine($slider('x', 1, 0, 5))";
        const song = songEditor(
            `${slider}.lpf(1)\n${PLAYING}`,
            `${slider}.lpf(5)\n${PLAYING}`,
        );
        song.type(endOf(song, '.lpf(5)'), '.');
        wait();
        const marked = `${slider}.lpf([5 ← 1]).\n${PLAYING}`;
        expect(song.shown()).toBe(marked);
        moveSlider(2);
        wait();
        expect(song.shown()).toBe(marked);
        land(
            `${slider.replace('1,', '2,')}.lpf(1)\n${PLAYING.replace('2', '3')}`,
        );
        wait();
        expect(song.shown()).toBe(marked.replace('$sine(2)', '$sine([2 ← 3])'));
    });

    it('loses them when an update of it plays', () => {
        const song = songEditor(PLAYING, 'a: $saw(5)\nb: $sine(2)\n');
        song.type(endOf(song, 'a: $saw(5)'), '.');
        wait();
        land('a: $saw(5)\nb: $sine(2)\n');
        wait();
        expect(song.shown()).toBe(song.text());
    });

    it('loses them with another text', () => {
        const song = songEditor(PLAYING, 'a: $saw(5)\n');
        song.type(endOf(song, 'a: $saw(5)'), '.');
        wait();
        song.open('a: $saw(5).\n', SONG);
        wait();
        expect(song.shown()).toBe('a: $saw(5).\n');
    });
});
