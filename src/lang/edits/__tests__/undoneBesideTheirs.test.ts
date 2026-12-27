import { describe, expect, it } from 'vitest';
import { undone } from '../undone';
import { charsOf, leftOf } from './markedUndo';

describe('undoing beside code that others wrote', () => {
    it.each([
        // What comes back is where what took its place is, before their code.
        ['f({ fm: ⟪1⟫«, sync: 5»‹4› })', 'f({ fm: 4, sync: 5 })'],
        ['f(⟪200⟫«, { res: 1 }»‹400›)', 'f(400, { res: 1 })'],
        ['$mix([1, ⟪2⟫«, 9»‹3›])', '$mix([1, 3, 9])'],
        ["a: ⟪$saw('c2')⟫«.amp(3)»‹$tri('c2')›", "a: $tri('c2').amp(3)"],
        ['f({ fm: ‹1›«$abs(»⟪5⟫«)» })', 'f({ fm: $abs(1) })'],
        // So is a value that they put something around.
        ['f({ fm: «$abs(»‹1›⟪5⟫«)» })', 'f({ fm: $abs(1) })'],
        ['f({ fm: ‹$sine(1)›«$abs(»⟪5⟫«)» })', 'f({ fm: $abs($sine(1)) })'],
        ['f(«$abs(»⟪4⟫‹1›«)»)', 'f($abs(1))'],
        ['f(2, ‹1›«$abs(»⟪4⟫«)»)', 'f(2, $abs(1))'],
        [
            'f(«$mix([»⟪4⟫‹1›«, 7], { mode: 1 })»)',
            'f($mix([1, 7], { mode: 1 }))',
        ],
        // One that nothing comes back for stays in what they put around it.
        ['f(«$abs(»⟪4⟫«)»)', 'f($abs(4))'],
        // Nothing comes back beside a value that they wrote in its place.
        ['f({ fm: ⟨1⟩«7»‹4›, sync: 2 })', 'f({ fm: 7, sync: 2 })'],
        ['f({ ⟨fm⟩«shape»‹sync›: 1 })', 'f({ shape: 1 })'],
        ["a: ⟨$saw⟩«$sine»‹$tri›('c2')", "a: $sine('c2')"],
        ['a: $`1 ⟨2⟩«4»‹3›`', 'a: $`1 4`'],
        // Their method is one of what is left, and their word is one still.
        ['f(⟪$abs(⟫$sine(2)⟪)⟫«.range(0, 5)»)', 'f($sine(2).range(0, 5))'],
        [
            "b: $mix([⟪$abs(⟫$sine('c2')⟪)⟫«.amp(3)»])",
            "b: $mix([$sine('c2').amp(3)])",
        ],
        [
            'f({ fm: ⟪$abs(⟫$sine(2)⟪)⟫«.range(0, 5)» })',
            'f({ fm: $sine(2).range(0, 5) })',
        ],
        [
            "a: ‹$saw('c2')›⟪$tri('d2'⟫⟨, { fm: 1 }⟩⟪)⟫«.amp(3)»",
            "a: $saw('c2').amp(3)",
        ],
        ["$saw('c2 ⟪d2⟫« e2»⟪ ⟫g2')", "$saw('c2  e2 g2')"],
        ["$saw('c2⟪ d2⟫« e2»⟪ g2⟫')", "$saw('c2 e2')"],
        // A method is its own, whatever they put before it.
        ["a: $saw('c2')«.hpf(1)»⟪.lpf(2)⟫", "a: $saw('c2').hpf(1)"],
        // What they wrote in place of older code is as that was.
        ["a: ⟦$saw('c2')⟧«$tri('d2')»⟪.lpf(2)⟫", "a: $tri('d2')"],
        ["a: $saw('⟦c2⟧«d2»⟪ e2⟫')", "a: $saw('d2')"],
        // What is around code that they replaced is theirs with it.
        ["a: ⟪$abs(⟫⟦$saw('c2')⟧«$tri('d2')»⟪)⟫", "a: $abs($tri('d2'))"],
        [
            "a: ⟪$mix([⟫⟦$saw('c2')⟧«$tri('d2'), $noise()»⟪])⟫",
            "a: $mix([$tri('d2'), $noise()])",
        ],
        // What they took from around code leaves it what it had.
        [
            "a: ⟦$abs(⟧$saw('c2')‹.lpf(400)›.amp(3)⟦)⟧",
            "a: $saw('c2').lpf(400).amp(3)",
        ],
        ["a: ⟦$mix([⟧$saw('c2'‹, { fm: 1 }›)⟦])⟧", "a: $saw('c2', { fm: 1 })"],
        ['a: ⟦$mix([⟧1‹, 2›⟦])⟧', 'a: 1'],
        ['a: $mix([‹1›⟨3⟩«6»⟦, 2⟧], { k: 1 })', 'a: $mix([6], { k: 1 })'],
        ["a: $saw('d⟪4⟫« e4»‹2›')", "a: $saw('d2 e4')"],
        // The step before that one took out another value there.
        ['a: $x({ pw: ⌊2⌋⌈11⌉⟪13⟫«, fm: 14» })', 'a: $x({ pw: 11, fm: 14 })'],
        // What they took from around a value leaves the one that was there.
        ["a: ⟦$abs(⟧⟪$tri('d2')⟫‹$saw('c2')›⟦)⟧", "a: $saw('c2')"],
        ['a: $x({ fm: ⟦$abs(⟧⟪25⟫‹400›⟦)⟧ })', 'a: $x({ fm: 400 })'],
        // So is a line that they took out and put back, also its mark.
        [
            "⟪// ⟫a: $saw('c2', {\n«// »⟨// ⟩«})\n»⟦})\n⟧b: $sine(1)",
            "a: $saw('c2', {\n})\nb: $sine(1)",
        ],
        // One object has the options that come back and theirs.
        [
            "f('c'«, { sync: 2 }»⟦, { ⟧‹fm: 1 ›⟦}⟧)",
            "f('c', { sync: 2, fm: 1 } )",
        ],
        ['f(⟦{ attack: 1⟧‹, decay: 2›⟦ }⟧)', 'f({ decay: 2 })'],
        [
            "f('c', ⟦{ ⟧‹fm: 1›⟦ }, ⟧«{ sync: 2 }»)",
            "f('c', { fm: 1, sync: 2 })",
        ],
        // A comment is part of no code.
        [
            "a: $saw('c2⟪ e2⟫')\nb: $noise()⦇ // quiet⦈",
            "a: $saw('c2')\nb: $noise() // quiet",
        ],
        [
            "a: $saw('c2⟪ e2⟫')\n⦇// ⦈b: $noise()",
            "a: $saw('c2')\n// b: $noise()",
        ],
    ])('%s is %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });
});

describe('undoing a step that others changed all of', () => {
    it.each([
        // A value that they changed twice.
        ['[1⟪, ⟫⟨3⟩⦅6⦆«8»⟦, 2⟧]', '[1, 8]'],
        // What it belongs to is gone.
        ['f({ «k: 4, »⦅fm: ⦆⟨1⟩⦇2⦈⦅, ⦆a: 0 })', 'f({ k: 4, a: 0 })'],
        ['f({ «k: 4, »⦅fm: b(⦆⟨1⟩⦇2⦈⦅), ⦆a: 0 })', 'f({ k: 4, a: 0 })'],
        // A method is not in place of the entry that came after.
        ['[1⟪, $sine(5)⟫«.lpf(6)»⟦, 2⟧]', '[1, $sine(5).lpf(6)]'],
    ])('%s leaves nothing to undo, %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
        expect(undone(charsOf(marked)).waits.size).toBe(0);
    });
});

describe('undoing what would spoil a statement', () => {
    it('leaves a method of theirs on a module that they deleted and wrote again', () => {
        const marked = 'f(«$abs(»⟨$abs(⟩56«)»⟨)⟩«.lpf(7)»⦅.lpf(7)⦆)';
        expect(leftOf(marked)).toBe('f($abs(56).lpf(7))');
    });

    it.each([
        // It would not parse.
        ["a: ‹$saw('c2', { fm: 1 })›⟪$tri('d2⟫« e2»⟪')⟫", "a: $tri('d2 e2')"],
        [
            "a: $mix(‹[1, 2]›⟪$saw('⟫⟨c⟩«d»⟪2')⟫).amp(3)",
            "a: $mix($saw('d2')).amp(3)",
        ],
        [
            "a: $saw('c2'⟪, { fm: ⟫⟨$sine(1, 2)⟩«$tri(3)»⟪ }⟫)",
            "a: $saw('c2', { fm: $tri(3) })",
        ],
        ["a: ⟦$saw('c2')⟧‹.hpf(100)›⟦.amp(3)⟧«$tri('d2')»", "a: $tri('d2')"],
        [
            'f({ fm: ⟦$sine(1)⟧‹.abs()›⟦.range(0, 5)⟧«$tri(3)» })',
            'f({ fm: $tri(3) })',
        ],
        [
            'f({ fm: ‹1›⟪$sine(2)⟫«.range(0, 5)» })',
            'f({ fm: $sine(2).range(0, 5) })',
        ],
        ['f(⟪a⟫«, b»)', 'f(a, b)'],
        // It would have options twice.
        [
            "a: $saw(«'d2', { sync: 2 }»‹'c2', { fm: 1 }›)",
            "a: $saw('d2', { sync: 2 })",
        ],
        // It would have a word that nobody wrote.
        ['f({ fm: ‹3›⟪0.5⟫«5» })', 'f({ fm: 0.55 })'],
        ['f({ fm: ‹3›⟪0.⟫⟨5⟩«7» })', 'f({ fm: 0.7 })'],
        ['f({ fm: ‹3›⟨0⟩«1»⟪.5⟫ })', 'f({ fm: 1.5 })'],
        ['a: $`1 ⟨3⟩«4»⟪ ⟫2`', 'a: $`1 4 2`'],
        ['f({ fm: 2⟪5⟫«0» })', 'f({ fm: 250 })'],
        ['⟦c⟧«lead»⟪: a()\n⟫b: d', 'lead: a()\nb: d'],
        ['a: b⟪q⟫«r»()', 'a: bqr()'],
        // It would when it is no comment.
        ['a: b\n‹// ›⟦b: $mix([⟧‹[70], ›⟦56])\n⟧c: d', 'a: b\nc: d'],
        [
            "«// »a: $saw('c2'⟪, { fm: 1⟫«, sync: 2»⟪ }⟫)",
            "// a: $saw('c2', { fm: 1, sync: 2 })",
        ],
        [
            "«// »a: $saw('c'‹, {\n    fm: 1,\n}›)\nb: c",
            "// a: $saw('c')\nb: c",
        ],
    ])('%s stays as it is, %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });

    it('undoes the rest of the step', () => {
        expect(leftOf('a: 2⟪5⟫«0»\nb: ‹1›⟪2⟫\nc: d⟪.e()⟫')).toBe(
            'a: 250\nb: 1\nc: d',
        );
    });

    it('undoes the rest of the statement', () => {
        const marked = "a: $saw('c2⟪ d2⟫', { fm: 2⟪5⟫«0» }).lpf(‹100›⟪200⟫)";
        expect(leftOf(marked)).toBe("a: $saw('c2', { fm: 250 }).lpf(100)");
    });

    it('leaves what took the place of older code that theirs needs', () => {
        const older = "c: ⌊$tri('g2')⌋";
        expect(leftOf(`${older}⟪$pulse('a1')⟫«.hpf(2)»`)).toBe(
            "c: $pulse('a1').hpf(2)",
        );
        // The step before took out one end of it, and this one the rest.
        expect(leftOf("c: $a('g2')‹.am›⌊p(3)⌋⟪.lpf(4)⟫«.hpf(2)»")).toBe(
            "c: $a('g2').lpf(4).hpf(2)",
        );
        expect(leftOf(`${older}⟪$pulse('a1')⟫`)).toBe('c: ');
    });

    it('leaves what did not parse before, but not where others wrote', () => {
        expect(leftOf('f({ a:⟪ 1⟫, b: ⟦2⟧ })')).toBe('f({ a:, b:  })');
        expect(leftOf('f({ a:⟪ 1⟫, b: ‹2›⟨3⟩«4» })')).toBe('f({ a: 1, b: 4 })');
    });
});
