import { parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { playablePatch } from '../playable';

const PLAYED = "bass: $saw('c2').lpf(800)\nkick: $sine(2)\n";

describe('what an update plays', () => {
    it('is the patch as written when nothing is missing', () => {
        const source = PLAYED.replace('800', '900 /* brighter */');
        expect(playablePatch(source, PLAYED)).toBe(source);
    });

    it.each([
        [
            'keeps the value that is being rewritten',
            "bass: $saw('d2').lpf(_)\nkick: $sine(3)\n",
            ["bass: $saw('d2').lpf(800)", 'kick: $sine(3)'],
        ],
        [
            'leaves out a step without a name',
            "bass: $saw('d2').lpf(800)._\nkick: $sine(2)\n",
            ["bass: $saw('d2').lpf(800)", 'kick: $sine(2)'],
        ],
        [
            'leaves out a new track',
            `${PLAYED}lead: _\n`,
            ["bass: $saw('c2').lpf(800)", 'kick: $sine(2)'],
        ],
        [
            'leaves out a new declaration',
            `const _ = _\n${PLAYED}`,
            ["bass: $saw('c2').lpf(800)", 'kick: $sine(2)'],
        ],
        [
            'keeps the layout of finished lines',
            "bass: $saw('c2')\n    .lpf(  800)\nkick: $sine(_)\n",
            ["bass: $saw('c2')\n    .lpf(  800)", 'kick: $sine(2)'],
        ],
    ])('%s', (_, source, expected) => {
        expect(playablePatch(source, PLAYED)).toBe(expected.join('\n;\n'));
    });

    it.each([
        [
            'let n = _\nn = 2\nlead: $saw(n)\n',
            ['let n = 1', 'n = 2', 'lead: $saw(n)'],
        ],
        [
            'let n = 1\nn = _\nlead: $sine(n)\n',
            ['let n = 1', 'n = 5', 'lead: $sine(n)'],
        ],
        [
            'let n = 7\n// n = 5\nlead: $saw(_)\n',
            ['let n = 7', 'lead: $saw(n)'],
        ],
    ])('gives names values as written: %j', (source, expected) => {
        const played = 'let n = 1\nn = 5\nlead: $saw(n)\n';
        expect(playablePatch(source, played)).toBe(expected.join('\n;\n'));
    });

    it('declares a name on its first line that plays', () => {
        const source = 'let n = _\nn = 2\nlead: $saw(n)\n';
        expect(playablePatch(source, null)).toBe(
            ['const n = 2', 'lead: $saw(n)'].join('\n;\n'),
        );
    });

    it('is the patch as written where a function changes what is outside', () => {
        const source = 'let n = 1\nconst f = () => { n = 2 }\nlead: _\n';
        expect(playablePatch(source, null)).toBe(source);
    });

    it('is only what is finished on a first run', () => {
        const source = 'bass: $saw(1)\nlead: 1 + _\n';
        expect(playablePatch(source, null)).toBe('bass: $saw(1)');
    });

    it('is the patch as written where it holds code no tree can', () => {
        const source = 'for (const i of [1]) { $out(i) }\nlead: _\n';
        expect(playablePatch(source, PLAYED)).toBe(source);
    });

    it('parses', () => {
        const source = "bass: $saw('c2').lpf(1 ? _ : _)\nkick: { a: _ }\n";
        const { recovered } = parseShoreline(playablePatch(source, PLAYED));
        expect(recovered).toBe(false);
    });
});
