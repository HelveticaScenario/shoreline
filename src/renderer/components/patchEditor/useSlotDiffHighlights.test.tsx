// @vitest-environment jsdom

import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { unmount } from '../../__tests__/mount';
import { clearSlotRunState, renameSlotRunBuffer } from '../../app/slotRunState';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../session/sessionBridge';
import { computeLiveBufferVisuals } from '../monaco/liveSlotStatus';
import {
    addLine,
    ANA,
    begin,
    dragNumber,
    endOf,
    land,
    moveMain,
    moveSlider,
    PASS_MS,
    setShowPlayingCode,
    share,
    SONG,
    songEditor,
    wait,
    waitForControls,
} from './__tests__/songEditor';

vi.mock('../monaco/liveSlotStatus', { spy: true });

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

describe('the setting that shows the code that plays', () => {
    it('leaves only the outlines and their hovers while it is off', () => {
        const song = songEditor(
            'a: $saw(1).lpf(2)\nb: 1\nc: 2',
            'a: $saw(5)\nc: 2',
        );
        const marked = song.shown();
        expect(marked).toContain('[5 ← 1]');
        expect(marked).toContain('{.lpf(2)}');
        expect(marked).toContain('~ b: 1');

        setShowPlayingCode(song, false);
        wait();
        expect(song.shown()).toBe('a: $saw([5])\nc: 2');
        expect(song.leftovers()).toMatchObject({ zones: 0 });
        const outlined = song
            .options()
            .find(({ className }) => className?.includes('dirty-span'));
        expect(outlined?.hoverMessage).toMatchObject({
            value: expect.stringContaining('Playing:'),
        });

        setShowPlayingCode(song, true);
        wait();
        expect(song.shown()).toBe(marked);
    });

    it.each([true, false])(
        'keeps what is typed at the end of an edit in its outline, set to %s',
        (showPlayingCode) => {
            const song = songEditor('a: $saw(1).lpf(2)', 'a: $saw(5).lpf(2)');
            setShowPlayingCode(song, showPlayingCode);
            song.type(endOf(song, 'lpf(2)'), '.x(');
            wait();
            song.type(endOf(song, '$saw(5'), '6');
            wait();
            song.type(endOf(song, '$saw(56'), '7');
            wait();
            expect(song.groups()).toEqual({ 567: 'self' });
            const outline = song
                .options()
                .find(({ className }) => className?.includes('dirty-span'));
            expect(outline?.className?.includes('--joined')).toBe(
                showPlayingCode,
            );
        },
    );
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

    describe('of a control being dragged', () => {
        const source = "s: $sine($slider('x', 1, 0, 5))\na: $saw(1)";
        const steps = Array.from({ length: 30 }, (_, i) => 2 + i / 10);

        it('waits until the control holds still', () => {
            const song = songEditor(source, source);
            const passes = vi.mocked(computeLiveBufferVisuals);
            passes.mockClear();
            dragNumber(song, "'x', ", steps, moveSlider);
            expect(passes).not.toHaveBeenCalled();
            waitForControls();
            expect(passes).toHaveBeenCalledOnce();
            expect(song.shown()).toBe(source.replace("'x', 1", "'x', 4.9"));
        });

        it('comes once for what is typed before it', () => {
            const song = songEditor(source, source);
            const at = endOf(song, '$saw(');
            song.type(at, '2', at + 1);
            const passes = vi.mocked(computeLiveBufferVisuals);
            passes.mockClear();
            dragNumber(song, "'x', ", steps, moveSlider);
            expect(passes).toHaveBeenCalledOnce();
            expect(song.shown()).toBe(
                source
                    .replace("'x', 1", "'x', 4.9")
                    .replace('$saw(1', '$saw([2 ← 1]'),
            );
        });

        it('leaves no mark on a line that it adds, while it goes on', () => {
            const song = songEditor('a: $saw(1)\n', 'a: $saw(1)\n');
            addLine(song, '$setMainGain(2)');
            moveMain(2);
            dragNumber(song, '$setMainGain(', steps, moveMain);
            expect(song.shown()).toBe(song.text());
        });

        it('marks a move that the engine does not play', () => {
            const song = songEditor(source, source);
            dragNumber(song, "'x', ", steps);
            waitForControls();
            expect(song.shown()).toBe(
                source.replace("'x', 1", "'x', [4.9 ← 1]"),
            );
        });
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

    const HEAD = 'const x = 1\nconst y = 2\n';

    it.each([0, 1])(
        'goes below a line that is typed above it, before it is drawn, from row %i',
        (row) => {
            const song = songEditor(HEAD + PLAYING, HEAD + LIVE, 3);
            expect(song.shown()).toBe(
                `${HEAD}a: $saw(1)\n~ b: $saw(2)\nkick: $saw(3)\n`,
            );
            song.scrollTo(row);
            song.type(endOf(song, 'a: $saw(1)'), '\n');
            expect(song.rowOf()).toBe(3 - row);
            expect(song.shown()).toBe(
                `${HEAD}a: $saw(1)\n\n~ b: $saw(2)\nkick: $saw(3)\n`,
            );
            wait();
            expect(song.rowOf()).toBe(3 - row);
        },
    );

    it('leaves the line of the caret in place when an update brings it', () => {
        const song = songEditor(LIVE, LIVE, 2);
        expect(song.rowOf()).toBe(1);
        land(PLAYING);
        wait();
        expect(song.shown()).toBe('a: $saw(1)\n~ b: $saw(2)\nkick: $saw(3)\n');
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
        const song = songEditor(HEAD + PLAYING, `${HEAD}${LIVE}\n`, 6);
        song.scrollTo(1);
        const typedOn = song.rowOf();
        song.type(song.text().length, 'b: $saw(2)');
        wait();
        expect(song.shown()).toBe(song.text());
        expect(song.rowOf()).toBe(typedOn);
    });

    it('comes after all lines of a statement that does not parse', () => {
        const song = songEditor(
            'a: 1\nb: 2\nc: 3\nx: $saw(4)',
            'x: $saw(5)\nc: 3\na: 1',
        );
        song.type(endOf(song, '(5)'), '\n  .lpf(');
        wait();
        expect(song.shown()).toBe(
            'x: $saw([5 ← 4])\n  .lpf(\n~ b: 2\nc: 3\na: 1',
        );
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
