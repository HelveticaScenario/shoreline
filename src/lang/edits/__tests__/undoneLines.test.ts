import { describe, expect, it } from 'vitest';
import { undone } from '../undone';
import { charsOf, leftOf } from './markedUndo';

/** Expects a marked text to come out as one, with nothing left for later. */
function expectLeft(marked: string, left: string): void {
    expect(leftOf(marked)).toBe(left);
    expect(undone(charsOf(marked)).waits.size).toBe(0);
}

describe('undoing the deletion of lines where others wrote since', () => {
    it.each([
        // One key is enough, and each is on a line of its own.
        ['«b»‹a: $noise()\n›', 'b\na: $noise()\n'],
        ['«b»‹a: $noise()›', 'b\na: $noise()'],
        ['‹a: $noise()›«b»', 'a: $noise()\nb'],
        ['«/»‹a: $noise()\n›', '/\na: $noise()\n'],
        // What keeps them apart already is enough.
        ['«b\n»‹a: $noise()\n›', 'b\na: $noise()\n'],
        ['‹a: $noise()\n›«b»', 'a: $noise()\nb'],
        [
            'a: $noise()«\nb: $tri(1)»‹\nc: $tri(2)›',
            'a: $noise()\nb: $tri(1)\nc: $tri(2)',
        ],
        // Each line of several comes back, whatever is in them.
        [
            "a: $noise()\n«b: $saw('c2')»‹c: $mix([1, 2])\nd: $saw(1, { fm: 2 })\n›",
            "a: $noise()\nb: $saw('c2')\nc: $mix([1, 2])\nd: $saw(1, { fm: 2 })\n",
        ],
        ['«b»‹// loud\na: $noise()\n›', 'b\n// loud\na: $noise()\n'],
        // Theirs has several lines.
        [
            '«b: $mix([\n    1,\n])»‹a: $noise()\n›',
            'b: $mix([\n    1,\n])\na: $noise()\n',
        ],
        [
            'a: 1\n‹b: $noise()›«c: $mix([\n    1,\n])»\nd: 2',
            'a: 1\nb: $noise()\nc: $mix([\n    1,\n])\nd: 2',
        ],
        // It is not finished.
        [
            'a: 1\n«b: $mix([1»‹c: $noise()›\nd: 2',
            'a: 1\nb: $mix([1\nc: $noise()\nd: 2',
        ],
        // It is a comment.
        ['«// b»‹a: $noise()\n›', '// b\na: $noise()\n'],
        // They wrote on both sides of where a line was.
        [
            'a: 1\n«b»‹c: $saw(1, 2)›«: $noise()»\nd: 2',
            'a: 1\nc: $saw(1, 2)\nb: $noise()\nd: 2',
        ],
        [
            'a: 1\n«b: $mix([\n    1»‹c: $noise()›«,\n])»\nd: 2',
            'a: 1\nc: $noise()\nb: $mix([\n    1,\n])\nd: 2',
        ],
    ])('%j is %j', expectLeft);

    it.each([
        // A part of a line is no line.
        ["a: ‹$saw('c2')›«$noise()»", 'a: $noise()'],
        // An entry is none either.
        [
            "a: $saw('c2', {\n‹    fm: 1,\n›«    pw: 2,»\n})",
            "a: $saw('c2', {\n    fm: 1,\n    pw: 2,\n})",
        ],
    ])('%j is %j, with no line break written', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });
});

describe('undoing a paste over lines where others wrote in it since', () => {
    it.each([
        ['a: $saw(1, 2)\n', 'a: $saw(1, 2)\nc: $tri(4)\n'],
        [
            'a: $noise()\nb: $saw(1, { fm: 1, pw: 2 })\n',
            'a: $noise()\nb: $saw(1, { fm: 1, pw: 2 })\nc: $tri(4)\n',
        ],
    ])('brings back %j', (gone, left) => {
        const marked = `‹${gone}›⟪c: $tri(⟫⟨3⟩«4»⟪)\nd: $noise()\n⟫e: 1`;
        expectLeft(marked, `${left}e: 1`);
    });

    it('brings them back without their last line break', () => {
        expectLeft(
            '‹a: $saw(1, 2)›⟪c: $tri(⟫⟨3⟩«4»⟪)⟫\ne: 1',
            'a: $saw(1, 2)\nc: $tri(4)\ne: 1',
        );
    });
});

describe('undoing a line below ones that others took out and wrote again', () => {
    it.each(['a: $saw(1, 2)\nb: $noise()\n', 'a: $noise()\nb: $saw(1, 2)\n'])(
        'takes it out below %j',
        (gone) => {
            const again = gone.split('\n')[1];
            const marked = `«${again}\n»⟦${gone}⟧⟪t: $noise()\n⟫q: 1`;
            expectLeft(marked, `${again}\nq: 1`);
        },
    );
});

describe('undoing near lines that are commented out', () => {
    it.each([
        // The value in them is of the step before.
        [
            '// a: $saw(\n//   ⦅1⦆«3»,\n// )\nb: $tri(‹2›⟪4⟫)«.amp(9)»',
            '// a: $saw(\n//   3,\n// )\nb: $tri(2).amp(9)',
        ],
        [
            '// a: $saw(\n//   ⟦1⟧«3»,\n// )\nb: $tri(‹2›⟪4⟫)',
            '// a: $saw(\n//   3,\n// )\nb: $tri(2)',
        ],
        // The step changed one and then deleted them.
        [
            '‹// a: $saw(\n//   1›⦅3⦆‹,\n// )\n›b: ⟦1⟧«2»',
            '// a: $saw(\n//   1,\n// )\nb: 2',
        ],
        // The step changed a value that others commented out.
        ['«// »a: $saw(\n«// »  ‹1›⟪3⟫,\n«// »)', '// a: $saw(\n//   1,\n// )'],
        // Others changed one in lines that were comments before the step.
        [
            '‹// ›a: $saw(\n‹// ›  ⟨1⟩«3»,\n‹// ›)\nb: 1',
            '// a: $saw(\n//   3,\n// )\nb: 1',
        ],
    ])('%j is %j', expectLeft);

    it('has a note come back above code that others wrote', () => {
        expectLeft('‹// it is loud\n›«b: 1»\n', '// it is loud\nb: 1\n');
    });
});

describe('undoing amid comment marks that others wrote or left', () => {
    it.each([
        // The marks are those of the lines that come back.
        ['b: 1\n«// »‹a: $noise()\n›', 'b: 1\n// a: $noise()\n'],
        ['b: 1\n«// »‹a: $noise()›\nc: 1', 'b: 1\n// a: $noise()\nc: 1'],
        [
            "b: 1\n«// »‹a: $saw('c2', {\n›«//   »‹fm: 1,\n›«// »‹}).amp(3)\n›",
            "b: 1\n// a: $saw('c2', {\n//   fm: 1,\n// }).amp(3)\n",
        ],
        // A mark that is left of a line does no harm to the next.
        [
            "‹// ›a: $saw('c2', {\n‹// ›  fm: 1,\n‹// ›⟦  pw: 2,\n⟧‹// ›}).amp(3)\n",
            "// a: $saw('c2', {\n//   fm: 1,\n// // }).amp(3)\n",
        ],
        [
            "‹// ›a: $saw('c2', {\n‹// ›⟦  pw: 2,\n⟧‹// ›}).amp(3)\n",
            "// a: $saw('c2', {\n// // }).amp(3)\n",
        ],
    ])('%j is %j', expectLeft);
});

describe('undoing a line that is not finished', () => {
    it.each(['b:', 'b: ', 'b: $mix(', 'b: $mix([1, ', 'const c =', "b: $p('"])(
        'takes out %j above a statement that others wrote since',
        (line) => {
            for (const theirs of ['z: $noise()\n', 'const d = 1\n']) {
                expectLeft(`a: 1\n⟪${line}\n⟫«${theirs}»`, `a: 1\n${theirs}`);
            }
        },
    );

    it.each(['b: $mix(', 'b: $mix([1, ', '$out($saw(1, {'])(
        'takes out %j above a call that others wrote since',
        (line) => {
            expectLeft(`⟪${line}\n⟫«$out($noise())\n»`, '$out($noise())\n');
        },
    );

    it('leaves what others wrote in it', () => {
        expectLeft(
            'a: 1\n⟪b: $mix(\n    $saw(⟫«2»⟪)⟫',
            'a: 1\nb: $mix(\n    $saw(2)',
        );
    });
});
