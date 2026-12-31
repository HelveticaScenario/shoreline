// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';
import {
    ANA,
    endOf,
    land,
    moveSlider,
    share,
    SONG,
    songEditor,
    wait,
    waitForControls,
} from './__tests__/songEditor';

describe('a statement that does not parse', () => {
    const PLAYING = 'a: $saw(1)\nb: $sine(2)\n';

    /** A song with a mark in track `a`, which a dot at its end breaks. */
    function brokenSong() {
        const song = songEditor(PLAYING, 'a: $saw(5)\nb: $sine(2)\n');
        song.type(endOf(song, 'a: $saw(5)'), '.');
        wait();
        expect(song.shown()).toBe('a: $saw([5 ← 1]).\nb: $sine(2)\n');
        return song;
    }

    it('keeps its marks, which move with the text', () => {
        const song = brokenSong();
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

    it('keeps them where its text runs into that of the next', () => {
        const song = songEditor(
            'a: $saw(1)\n$setTempo(2)',
            'a: $saw(5)\n$setTempo(6)',
        );
        song.type(endOf(song, '(5)'), '.');
        song.type(endOf(song, '(6)'), '.');
        wait();
        expect(song.shown()).toBe('a: $saw([5 ← 1]).\n$setTempo([6 ← 2]).');
    });

    it.each([
        ['.gain(3)', "'x"],
        ['.gain(4)', '}'],
        ['.gain(4)', '2'],
    ])('is no new one where it still parses (%s, %s)', (step, typed) => {
        const song = songEditor('a: $saw(1).gain(3)', `a: $saw(1)${step}`);
        let at = endOf(song, '$saw(1)');
        for (const key of typed) {
            song.type(at++, key);
            wait();
            expect(song.shown()).toMatch(/^a: \$saw\(1\)\{\.gain\(3\)\}/);
        }
    });

    it('is compared with the one of its kind that it was', () => {
        const song = songEditor(
            '$out($saw(1))\n$out($sine(2))',
            '$out($sine(5))',
        );
        const marked = song.shown();
        expect(marked).toContain('$out($sine([5 ← 2]))');
        song.type(endOf(song, '(5))'), '.');
        wait();
        expect(song.shown()).toBe(`${marked}.`);
    });

    it.each([
        ['a track is typed below it', '(5).', ['\n', 'n', ': 1']],
        ['a track is typed below it at once', '(5).', ['\nn: 1']],
        ['a line is typed above it', '', ['\n']],
        ['a track comes in above it', '', ['n: 1\n']],
    ])('keeps them when %s', (_, after, typed) => {
        const song = brokenSong();
        let at = endOf(song, after);
        for (const text of typed) {
            song.type(at, text);
            wait();
            at += text.length;
        }
        expect(song.shown()).toContain('a: $saw([5 ← 1]).\n');
        expect(song.text().replace(typed.join(''), '')).toBe(
            'a: $saw(5).\nb: $sine(2)\n',
        );
    });

    it('marks them by whose edit it is, as claims and peers come and go', () => {
        const song = brokenSong();
        share([ANA]);
        wait();
        expect(song.groups()).toEqual({ 5: 'unclaimed' });
        share([ANA], { 'track:a': 'ana' });
        wait();
        expect(song.groups()).toEqual({ 5: 'other' });
        expect(song.options()[0].hoverMessage).toMatchObject({
            value: expect.stringContaining('· Ana'),
        });
        share([], { 'track:a': 'ana' });
        wait();
        expect(song.groups()).toEqual({ 5: 'orphaned' });
        share([], { 'track:a': 'me' });
        wait();
        expect(song.groups()).toEqual({ 5: 'self' });
    });

    it('loses that of a control once a move of it plays', () => {
        const song = songEditor(
            "s: $sine($slider('x', 1, 0, 5)).lpf(1)",
            "s: $sine($slider('x', 4, 0, 5)).lpf(5)",
        );
        song.type(song.text().length, '.hpf(');
        wait();
        expect(song.shown()).toBe(
            "s: $sine($slider('x', [4 ← 1], 0, 5)).lpf([5 ← 1]).hpf(",
        );
        const at = endOf(song, "'x', ");
        song.edit([{ at, end: at + 1, text: '2' }]);
        moveSlider(2);
        wait();
        expect(song.shown()).toBe(
            "s: $sine($slider('x', 2, 0, 5)).lpf([5 ← 1]).hpf(",
        );
    });

    it('shows what plays after a move of a control that it lacks', () => {
        const song = songEditor(
            "s: $sine($slider('x', 1, 0, 5))",
            's: $sine(3)',
        );
        song.type(song.text().length, '.');
        wait();
        moveSlider(2);
        waitForControls();
        expect(song.shown()).toBe("s: $sine([3 ← $slider('x', 2, 0, 5)]).");
    });

    it.each(['zed: $tri(9).', 'a: $square(9).', '$tri('])(
        'loses them when `%s` replaces it',
        (code) => {
            const song = brokenSong();
            song.type(endOf(song, '(5).'), '\nn: 1');
            song.type(0, code, endOf(song, '(5).'));
            wait();
            expect(song.shown()).toBe(`${code}\n[n: 1]\nb: $sine(2)\n`);
        },
    );

    it('loses them when an update of it plays', () => {
        const song = brokenSong();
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
