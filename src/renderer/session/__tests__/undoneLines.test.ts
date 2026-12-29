import { describe, expect, it } from 'vitest';
import { openTogether } from './undoTogether';

type Who = 'ann' | 'ben';
/** Where someone edits, with what goes between two bars, and what they write there. */
type Edit = readonly [who: Who, place: string, added: string];
/** An undo or a redo, and the text that both have then. */
type Undo = readonly [who: Who, way: 'redo' | 'undo', left: string];

const isUndo = (step: Edit | Undo): step is Undo => /^[ru]/.test(step[1]);

describe.each([
    ['typed', true],
    ['pasted', false],
])('undoing near lines that come back, with code that is %s', (_, isTyped) => {
    /** Has each edit be a step of its own. */
    function expectTexts(playing: string, steps: readonly (Edit | Undo)[]) {
        const { put, take, text } = openTogether(playing);
        for (const step of steps) {
            const isUser = step[0] === 'ann';
            if (isUndo(step)) {
                const [who, way, left] = step;
                expect(take(way, isUser), `${who} ${way}`).toBe(left);
                continue;
            }
            const [before, gone, after] = step[1].split('|');
            const at = text.toJSON().indexOf(before + gone + after);
            expect(at, step[1]).not.toBe(-1);
            const start = at + before.length;
            const all = { added: step[2], end: start + gone.length, start };
            const [first, ...keys] = isTyped ? step[2] : [step[2]];
            put({ ...all, added: first ?? '' }, { isApart: true, isUser });
            keys.forEach((added, i) => {
                const next = start + i + 1;
                put({ added, end: next, start: next }, { isUser });
            });
        }
    }

    it('brings back lines beside one that someone wrote there', () => {
        const [a, cut] = [
            'a: $mix([1, 2, 3])\n',
            "z: $noise()\nk: $saw('g2')\n",
        ];
        const b = "b: $saw('c2')";
        expectTexts(a + cut, [
            ['ben', `|${cut}|`, ''],
            ['ann', `${a}||`, b],
            ['ben', 'undo', `${a}${b}\n${cut}`],
            ['ben', 'redo', a + b],
            ['ben', 'undo', `${a}${b}\n${cut}`],
            ['ann', 'undo', `${a}\n${cut}`],
        ]);
    });

    it('brings back a whole patch beside one key', () => {
        expectTexts('a: $noise()\n', [
            ['ben', '|a: $noise()\n|', ''],
            ['ann', '||', 'b'],
            ['ben', 'undo', 'b\na: $noise()\n'],
        ]);
    });

    it.each(['b:', 'b: $mix('])(
        'undoes %j beside lines that came back',
        (b) => {
            expectTexts('a: $noise()\nc: $tri(1)\n', [
                ['ben', '|c: $tri(1)\n|', ''],
                ['ann', 'a: $noise()\n||', b],
                ['ben', 'undo', `a: $noise()\n${b}\nc: $tri(1)\n`],
                ['ann', 'undo', 'a: $noise()\n\nc: $tri(1)\n'],
            ]);
        },
    );

    it('brings back a line where someone wrote another', () => {
        // Typed, theirs is on both sides of where the line was.
        const both = isTyped
            ? 'b: $saw(1, 2)\nd: $tri(4)'
            : 'd: $tri(4)\nb: $saw(1, 2)';
        expectTexts('a: 1\nb: $saw(1, 2)\nc: 3\n', [
            ['ben', '|b: $saw(1, 2)|', ''],
            ['ann', 'a: 1\n||', 'd: $tri(4)'],
            ['ben', 'undo', `a: 1\n${both}\nc: 3\n`],
            ['ben', 'redo', 'a: 1\nd: $tri(4)\nc: 3\n'],
        ]);
    });

    it('brings back what someone else deleted, once each undoes theirs', () => {
        expectTexts('a: $saw(1, 2)\nb: $noise()\n', [
            ['ann', '|b: $noise()\n|', ''],
            ['ben', '|a: $saw(1, 2)\n|', ''],
            ['ann', 'undo', 'b: $noise()\n'],
            ['ben', 'undo', 'a: $saw(1, 2)\nb: $noise()\n'],
        ]);
    });

    it.each([
        "a: $saw('c2', { fm: 1, pw: 2 })\nz: $noise()\n",
        'a: $saw(1, 2)\n',
    ])('brings back %j, which a paste took the place of', (old) => {
        const left = `${old}c: $tri(4)\nq: 1\n`;
        expectTexts(`${old}q: 1\n`, [
            ['ben', `|${old}|`, 'c: $tri(3)\nd: $saw(1).amp(4)\n'],
            ['ann', '$tri(|3|)', '4'],
            ['ben', 'undo', left],
            ['ann', 'undo', left.replace('4', '3')],
        ]);
    });

    it.each([
        'a: $noise()\nb: $saw(1, { fm: 2 })\n',
        'a: $saw(1, 2)\nb: $noise()\n',
    ])('takes out a line below %j, which came back', (above) => {
        const first = `${above}q: $noise().amp(3)\n`;
        const added = `${above}t: $pulse(1)\nq: $noise().amp(3)\n`;
        expectTexts(`${above}q: $noise()\n`, [
            ['ann', 'q: $noise()||', '.amp(3)'],
            ['ann', '||q:', 't: $pulse(1)\n'],
            ['ben', `|${above}|`, ''],
            ['ben', 'undo', added],
            ['ann', 'undo', first],
            ['ann', 'redo', added],
            ['ann', 'undo', first],
            ['ann', 'undo', `${above}q: $noise()\n`],
        ]);
    });

    it('leaves a track that comes back commented out as it was', () => {
        const patch = 'b: $saw(1)\n// a: $noise()\n';
        expectTexts(patch, [
            ['ann', '|// |a', ''],
            ['ben', '|a: $noise()\n|', ''],
            ['ann', 'undo', 'b: $saw(1)\n// '],
            ['ben', 'undo', patch],
        ]);
    });

    it.each([
        ['a: $noise()', '\nq: $tri(1)\n'],
        ['a: $noise()\nq: $tri(1)', '\nx: $sine(9)\n'],
        ['a: $noise()\nq: $tri(1)', ''],
    ])(
        'brings back %j, whose paste someone changed the last line of',
        (old, after) => {
            const theirs = 'd: $saw(5)';
            expectTexts(old + after, [
                ['ben', `|${old}|${after}`, 'c: $tri(3)\nd: $saw(4)'],
                ['ann', '$saw(|4|', '5'],
                ['ben', 'undo', `${old}\n${theirs}${after}`],
                ['ann', 'undo', `${old}\nd: $saw(4)${after}`],
            ]);
        },
    );

    it('brings back a call of a function that someone deleted since', () => {
        const lib = 'const lib = { mixed: (a, b) => $sine(a.x, b) }\n';
        const track = 'a: lib.mixed({ x: 1 }, { fm: 2 }).gain(4)\n';
        expectTexts(lib + track, [
            ['ann', `|${track}|`, ''],
            ['ben', '||const', '// '],
            ['ann', 'undo', `// ${lib}${track}`],
        ]);
    });

    it('undoes a value in the last of the lines that came back', () => {
        const patch = (fm: number) =>
            `a: $noise()\nb: $noise()\nc: $saw({ fm: ${fm} })\n`;
        expectTexts(patch(1), [
            ['ann', 'fm: |1|', '3'],
            // From the end of a line to the end of another.
            ['ben', '$noise()|\nb: $noise()\nc: $saw({ fm: 3 })|', ''],
            ['ben', 'undo', patch(3)],
            ['ann', 'undo', patch(1)],
        ]);
    });

    it('undoes a step below lines that are commented out', () => {
        const patch = (first: number, second: number, more = '') =>
            `// a: $saw(\n//   ${first},\n// )\nb: $tri(${second})${more}\n`;
        expectTexts(patch(1, 2), [
            ['ann', '//   |1|', '3'],
            ['ann', '$tri(|2|', '4'],
            ['ben', '$tri(4)||', '.amp(9)'],
            ['ann', 'undo', patch(3, 2, '.amp(9)')],
            ['ann', 'undo', patch(1, 2, '.amp(9)')],
        ]);
    });

    it('undoes a step above lines that are commented out only in part', () => {
        const patch = (b: string) =>
            `// a: 1\n${b}\n// c: g(\n  1,\n)\n// d: h(\n  3,\n  4,\n)\n`;
        const cut = ': f(1)\n// c: g(\n  1,\n)\n// d: h(\n  3';
        expectTexts(patch('b: f(1, 2)'), [
            ['ann', 'f(1|, 2|', ''],
            ['ben', `b|${cut}|`, ''],
            ['ben', 'undo', patch('b: f(1)')],
            ['ben', '||b:', '// '],
            ['ann', 'undo', patch('// b: f(1, 2)')],
        ]);
    });

    it('undoes a value in lines that someone commented out since', () => {
        expectTexts('a: $saw(\n  1,\n)\n', [
            ['ann', '|1|', '3'],
            ['ben', '||a: $saw', '// '],
            ['ben', '||  3', '// '],
            ['ben', '||)', '// '],
            ['ann', 'undo', '// a: $saw(\n//   1,\n// )\n'],
        ]);
    });

    it.each([
        [
            'const mixed = (a, b) => $sine(a.x, b)\na: mixed({ x: 1 }',
            ', { fm: 2 }',
            ').gain(4)\n',
        ],
        ['const f = (a) => (b) => $sine(a + b)\na: f(1)', '(2)', '.gain(4)\n'],
        [
            `const lib = { mixed: (a, b) => a.x }\n${'x: $noise()\ny: $tri(1)\n'.repeat(3)}a: lib.mixed({ x: 1 }`,
            ', { fm: 2 }',
            ').gain(4)\n',
        ],
    ])(
        "brings back in %j what the patch's own function takes",
        (before, gone, after) => {
            const left = after.replace('4', '3');
            expectTexts(before + gone + after, [
                ['ann', `|${gone}|${after}`, ''],
                ['ben', 'gain(|4|', '3'],
                ['ann', 'undo', before + gone + left],
            ]);
        },
    );
});
