import { describe, expect, it } from 'vitest';
import { leftOf } from './markedUndo';

describe('undoing code that others wrote in', () => {
    it.each([
        // Options are the braces around the entries that are left.
        ["$saw('c'⟪, { fm: 1«, sync: 2» }⟫)", "$saw('c', { sync: 2 })"],
        ["$saw('c'⟪, { «sync: 2, »fm: 1 }⟫)", "$saw('c', { sync: 2, })"],
        ["$saw('c'⟪, {«sync: 2»}⟫)", "$saw('c', {sync: 2})"],
        ['$saw(⟪{ fm: 1«, sync: 2» }⟫)', '$saw({ sync: 2 })'],
        ["$saw('c'⟪, { fm: 1«, pw: 3», sync: 2 }⟫)", "$saw('c', { pw: 3 })"],
        ["$saw('c'⟪, { fm:⟫«, sync: 2» })", "$saw('c', { sync: 2 })"],
        [
            "$saw('c'⟪, {\n  fm: 1,\n«  sync: 2,\n»}⟫)",
            "$saw('c', {  sync: 2,\n})",
        ],
        // One comma stays between entries, and none before them.
        ['f({ a: 1⟪, «b: 2, »c: 3⟫ })', 'f({ a: 1, b: 2,  })'],
        ['[⟪a⟫«, b»]', '[b]'],
        ['[a⟪, x⟫«, b»]', '[a, b]'],
        // An entry that others wrote in is theirs, with all of it.
        ["$saw('c'⟪, { fm: ⟫«2»⟪ }⟫)", "$saw('c', { fm: 2 })"],
        ["$saw('c'⟪, { fm: 1«5», pw: 3 }⟫)", "$saw('c', { fm: 15 })"],
        ['f({ a: 1⟪, fm: $sine(⟫«2»⟪)⟫ })', 'f({ a: 1, fm: $sine(2) })'],
        ['[a⟪, $saw(⟫«2»⟪)⟫]', '[a, $saw(2)]'],
        ['f({ f⟪m: ⟫«2» })', 'f({ fm: 2 })'],
        ["$saw(⟪'{ a«, b» }'⟫)", "$saw('{ a, b }')"],
        ["$saw('c', { fm:⟪ 1«, sync: 2» }⟫)", "$saw('c', { fm: 1, sync: 2 })"],
        // So is a module, a statement, a comment, and a value.
        ["a: $saw('c')⟪.lpf(⟫«200»⟪)⟫", "a: $saw('c').lpf(200)"],
        ["a: $saw('c')⟪.⟫«h»⟪pf(100)⟫", "a: $saw('c').hpf(100)"],
        [
            "a: $saw('c')⟪.lpf(1, { res: 1«, q: 2» })⟫",
            "a: $saw('c').lpf(1, { res: 1, q: 2 })",
        ],
        [
            "a: ⟪$mix([⟫$saw('c')⟪, $sine('d')⟫«, $tri('e')»⟪])⟫",
            "a: $mix([$saw('c'), $sine('d'), $tri('e')])",
        ],
        ["a: b\n⟪c: $saw('⟫«d»⟪')\n⟫e: f", "a: b\nc: $saw('d')\ne: f"],
        [
            '⟪const f = () => {\n  a()⟫«\n  b()»⟪\n}⟫',
            'const f = () => {\n  a()\n  b()\n}',
        ],
        ['a: b ⟪// hi⟫« there»', 'a: b // hi there'],
        ['f({ fm: 1‹0›⟪5⟫«0» })', 'f({ fm: 150 })'],
        // It keeps what joins it to the code that is left.
        ['f(⟪$sine(⟫«2»⟪) + ⟫a)', 'f($sine(2) + a)'],
        ['f(a⟪ + $sine(1).amp(⟫«2»⟪) * b⟫)', 'f(a + $sine(1).amp(2))'],
        ['f(a⟪ + b + 1⟫«5»)', 'f(a + 15)'],
        ['f(a⟪ ? $sine(⟫«2»⟪) : b⟫)', 'f(a ? $sine(2) : b)'],
        // What was in it for a while makes no difference.
        ['f([⟪$sine(1⟫⦅, { a: 1 }⦆⟪)⟫«.amp(2)»])', 'f([$sine(1).amp(2)])'],
        // Nothing comes back in place of it.
        ['f(‹5›⟪$sine(⟫«2»⟪)⟫)', 'f($sine(2))'],
        [
            "a: ‹$saw('c')›⟪$saw('d', { fm: 1⟫«, sync: 2»⟪ })⟫",
            "a: $saw('d', { fm: 1, sync: 2 })",
        ],
        [
            "f('c', ‹{ fm: 1 }›⟪{ sync: 2⟫«, pw: 3»⟪ }⟫)",
            "f('c', { sync: 2, pw: 3 })",
        ],
    ])('%s leaves %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });

    it.each([
        // Old code that it was put around, or at the end of.
        ['$saw(⟪{ fm: ⟫x⟪ }⟫)', '$saw(x)'],
        ['[⟪$saw(⟫a«.amp(2)»⟪)⟫]', '[a.amp(2)]'],
        ["$saw('c⟪2 d2⟫« e2»')", "$saw('c e2')"],
        // A block has no names or entries.
        [
            '() => {\n⟪  const g: number = 2\n⟫  return a«.lpf(3)»\n}',
            '() => {\n  return a.lpf(3)\n}',
        ],
        [
            '() => {\n  const a = 1⟪, b = 2⟫\n  c«.d»()\n}',
            '() => {\n  const a = 1\n  c.d()\n}',
        ],
        // Text that does not parse.
        ['a: f(1⟪, 2⟫\nb: g(«c»)', 'a: f(1\nb: g(c)'],
        ['[⟪a /* , { */⟫«, b»]', '[b]'],
    ])('%s goes, which leaves %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });
});

describe('undoing a deletion where others took out more', () => {
    it.each([
        ['f({ ⟦a: 1⟧‹, b: 2› })', 'f({ b: 2 })'],
        ['f({ a: 1⟦, ⟧‹b: 2, ›⟦c: 3⟧ })', 'f({ a: 1, b: 2,  })'],
        ['[‹a›⟦, b⟧«, c»]', '[a, c]'],
        ['[1⟦, 0⟧‹, [2, 3]›⟦, 5⟧«, [4]»]', '[1, [2, 3], [4]]'],
        // Options whose braces are gone.
        [
            "$saw('c', ⟦{\n⟧‹  fm: 1, // hi\n›⟦  sync: 2,\n}⟧«opts»)",
            "$saw('c',   { fm: 1 }, // hi\nopts)",
        ],
        ["$saw('c'⟦, { ⟧‹fm: 1, ›⟦sync: 2 }⟧)", "$saw('c', { fm: 1 }, )"],
        ['f({ ‹k: [›⟦1⟧‹], ›a: 0 })', 'f({ k: [], a: 0 })'],
        ["$saw('c', ⟦{ sync: 2⟧‹, fm: 1›⟦ }⟧)", "$saw('c', { fm: 1 })"],
    ])('%s is %s', (marked, whole) => {
        expect(leftOf(marked)).toBe(whole);
    });

    it.each([
        // The rest of an entry, a word or a line that they took out.
        ['f({ ‹fm: ›⟦1, ⟧b: 2 })', 'f({ b: 2 })'],
        ['f({ ⟦fm: ⟧‹1›⟨5⟩⟦, ⟧b: 2 })', 'f({ b: 2 })'],
        ["⟦a: $saw('c⟧‹2›⟨3⟩⟦')\n⟧b: c", 'b: c'],
        ['[a, ⟦[⟧‹1›⟨2⟩⟦], ⟧b]', '[a, b]'],
        // What they wrote over what took its place.
        ['f({ fm: ‹1›⟨5⟩«7» })', 'f({ fm: 7 })'],
        ['f({ fm: ‹a›⟨$sine(2)⟩«$tri(3)», b: 2 })', 'f({ fm: $tri(3), b: 2 })'],
        // What was in brackets that are gone.
        ['f({ fm: ⟦a(⟧‹1›⟦)⟧«4» })', 'f({ fm: 4 })'],
        ["x: ⟦a(⟧‹'c'›⟦)⟧«b()»", 'x: b()'],
    ])('%s stays %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });
});

describe('undoing a step that took out what others wrote during it', () => {
    it.each([
        ['f({ ⦇k: 1, ⦈a: 2 })', 'f({ k: 1, a: 2 })'],
        ['f({ ‹k: $sine(2)›⦇.lpf(3)⦈ })', 'f({ k: $sine(2).lpf(3) })'],
        ['f({ ⦅k: ⦆⦇6⦈⦅, ⦆a: 2 })', 'f({ a: 2 })'],
        ['f({ ⟦k: ⟧⦇3⦈⟨8⟩⟦, ⟧a: 2 })', 'f({ a: 2 })'],
        ['f({ k: ⦇3⦈⟪4⟫ })', 'f({ k: 3 })'],
        ['f({ ⟪k: ⟫⦇3⦈⟪4⟫ })', 'f({ k: 3 })'],
        [
            'f({ ⟪k: $sine(2⟫«, { a: »⦇4⦈⟪$saw(6)⟫« }»⟪)⟫ })',
            'f({ k: $sine(2, { a: 4 }) })',
        ],
        ["$saw('c'⟪, { a: 6⟫«, b: »⦇8⦈⟪9 }⟫)", "$saw('c', { b: 8 })"],
        ["$saw('c'⟪, { fm: 1⟫⦇, sync: 2⦈⟪ }⟫)", "$saw('c', { sync: 2 })"],
        ['f({ ⦇k: 3⦈⟪4⟫ })', 'f({ k: 3 })'],
        ['f({ k: ⟦0⟧⦇3⦈⟪4⟫ })', 'f({ k: 3 })'],
        ['f({ ‹k: ›⟦0⟧⦇3⦈ })', 'f({ k: 3 })'],
        ['f({ ‹k: [›⟦1⟧⦇3⦈‹], ›⟪b: 2, ⟫a: 0 })', 'f({ k: [3], a: 0 })'],
        [
            'f({ ‹k: $sine(1)›⦅.amp(⦆⟨2⟩⦇3⦈⦅)⦆‹, ›a: 0 })',
            'f({ k: $sine(1), a: 0 })',
        ],
        ['f({ ‹k: $sine(1›⟨2⟩⦇3⦈‹), ›a: 0 })', 'f({ k: $sine(3), a: 0 })'],
        ['f({ ‹k: $sine(1)›⟨2⟩⦇3⦈‹, ›a: 0 })', 'f({ k: 3, a: 0 })'],
        ['f({ ‹k: [›⟦1⟧⦇3⦈‹]›⦅, ⦆⟪b: 2⟫, a: 0 })', 'f({ k: [3], a: 0 })'],
        ['f({ ‹k: ›⦇3⦈⦅, ⦆⟪a: 2⟫ })', 'f({ k: 3 })'],
        ['f({ ⟪k: [2⟫⦇, 5⦈⟪], ⟫a: 0 })', 'f({ k: [2, 5], a: 0 })'],
        ['f({ ‹a: 0› }⟪, { k: ⟫⦇3⦈⟪4 }⟫)', 'f({ a: 0 }, { k: 3 })'],
        ['x: ⦅$saw()⦆⦇.lpf(1)⦈', 'x: '],
        ['x: $saw()‹.amp(2)›⦇.lpf(1)⦈', 'x: $saw().amp(2).lpf(1)'],
        ["f(⦅'ab⦆⦇c⦈⦅'⦆)", 'f()'],
        [
            'f([⦇, ⦈‹1›⟦, ⟧⟪$sine(5)⟫«.lpf(6)»⟪, ⟫2])',
            'f([1, $sine(5).lpf(6), 2])',
        ],
        ['f(‹$sine(1)›⦅.amp(3⦆⦇, 4⦈⦅)⦆‹.lpf(2)›)', 'f($sine(1).lpf(2))'],
        ['f({ ⦇k: $sine({⦈⦅a: 1⦆⦇})⦈ })', 'f({ k: $sine({}) })'],
        ["$saw('c'⟪, { ⟫⦇k: 2, ⦈⟪a: ⟫«6»⟪ }⟫)", "$saw('c', { k: 2, a: 6 })"],
        ['f(⦅$sine(1)⦆⦇.lpf(2⦈⦅, 3⦆⦇)⦈)', 'f()'],
        ['⟪x: $saw()\n⟫⦇y: $sine()\n⦈z: 1', 'y: $sine()\nz: 1'],
        // Nor does a comma stay that they put after what goes.
        ['f(1⟪, 2⟫«, »)', 'f(1)'],
        ['a: b⟪.lpf(1⟫«, »⟪)⟫', 'a: b'],
        ['f(‹1, 5›⦇, { a: 2 }⦈)', 'f(1, 5, { a: 2 })'],
        ["$saw('c')‹.lpf(1)›⦅x⦆«.amp(2)»", "$saw('c').lpf(1).amp(2)"],
    ])('%s is %s', (marked, whole) => {
        expect(leftOf(marked)).toBe(whole);
    });
});

describe('undoing where others wrote something again', () => {
    it.each([
        // What was there is as if nobody took it out.
        ["$saw('c'⟦, { fm: 1 }⟧«, { fm: 1 }»‹, 5›)", "$saw('c', { fm: 1 }, 5)"],
        ['f([⟦1⟧«1», 2‹, 3›])', 'f([1, 2, 3])'],
        // What the step wrote goes with it.
        ['f([⟨1⟩«1», 2‹, 3›])', 'f([, 2, 3])'],
        // So it does where some of that was there and some is the step's.
        ['f({ ⟦a: 5⟧⟨, ⟩«a: 5, »⟪b: 6⟫ })', 'f({ a: 5 })'],
        ['f({ «a: »⟦a: ⟧⌊1⌋«5, »⟦5⟧⟨, ⟩⟪b: 6⟫ })', 'f({ a: 5 })'],
        // A comma stays between what is left.
        ['[⟦1⟧⦇, $sine(2)⦈⟦, ⟧2]', '[$sine(2), 2]'],
    ])('%s is %s', (marked, whole) => {
        expect(leftOf(marked)).toBe(whole);
    });

    // A call has its options once, and each entry in them.
    it.each([
        [
            "$saw('c'‹, { fm: 1, shape: 2 }›«, { sync: 3 }»)",
            "$saw('c', { fm: 1, shape: 2, sync: 3 })",
        ],
        [
            "$saw('c'«, { sync: 3 }»‹, { fm: 1 }›)",
            "$saw('c', { sync: 3, fm: 1 })",
        ],
        [
            "$saw('c'‹, { fm: 1, shape: 2 }›«, { fm: 3 }»)",
            "$saw('c', { shape: 2, fm: 3 })",
        ],
        [
            "$saw('c'‹, { shape: 2, fm: 1 }›«, { fm: 3 }»)",
            "$saw('c', { shape: 2, fm: 3 })",
        ],
        [
            "$saw('c'‹, { shape: 2 }›«, { shape: 3 }»)",
            "$saw('c', { shape: 3 })",
        ],
        ["$saw('c'‹, { fm: 1›⟦, sync: 2⟧‹ }›)", "$saw('c', { fm: 1 })"],
        // Two options are apart though the comma between them went before.
        ['f({ ‹a: 1›«b: 2» })', 'f({ a: 1, b: 2 })'],
        ["f({ «'b': 2»‹'a': [1]› })", "f({ 'b': 2, 'a': [1] })"],
        ['f([{ c: 3, ‹a: g(1)›«b: 2» }])', 'f([{ c: 3, a: g(1), b: 2 }])'],
        ['f({ ‹a: 1›«a: 2» })', 'f({ a: 2 })'],
        // Options of two calls are not one.
        [
            'f($a({ b: 1 }‹), $c({ d: 2 }›)«.e»)',
            'f($a({ b: 1 }), $c({ d: 2 }).e)',
        ],
    ])('%s has its options as in %s', (marked, whole) => {
        expect(leftOf(marked)).toBe(whole);
    });
});

describe('undoing a move of what others changed since', () => {
    it.each([
        [
            "$saw('c', { ⟪shape: ⟫⟨3⟩«4»⟪, ⟫fm: 1‹, shape: 3› })",
            "$saw('c', { shape: 4, fm: 1 })",
        ],
        [
            "$saw('c')‹.lpf(200)›.hpf(3)⟪.lpf(⟫⟨2⟩«5»⟪00)⟫",
            "$saw('c').hpf(3).lpf(500)",
        ],
        [
            "‹a: $saw('c2')\n›b: $sine('d')\n⟪a: $saw('c⟫⟨2⟩«3»⟪')\n⟫",
            "b: $sine('d')\na: $saw('c3')\n",
        ],
    ])('%s leaves it there, %s', (marked, left) => {
        expect(leftOf(marked)).toBe(left);
    });

    it('puts back what they did not change', () => {
        expect(
            leftOf("$saw('c', { ⟪shape: 3, ⟫fm: 1‹, shape: 3› })«.amp(2)»"),
        ).toBe("$saw('c', { fm: 1, shape: 3 }).amp(2)");
    });
});

describe('undoing beside code that others did not change', () => {
    it.each([
        [
            '«// hi\n»x: $adsr({ attack: 1‹0, ›⟪5, ⟫decay: 5 })',
            '// hi\nx: $adsr({ attack: 10, decay: 5 })',
        ],
        ["$saw('c«2»', 10‹0, ›200)", "$saw('c2', 100, 200)"],
        [
            '(note: string‹, gain: number›) => a«2»',
            '(note: string, gain: number) => a2',
        ],
        ['f({ ‹fm: ›⟪sync: ⟫1 }).a«2»', 'f({ fm: 1 }).a2'],
        ['f({ fm: on ? ‹1 : 2›⟪3 : 4⟫ }).a«2»', 'f({ fm: on ? 1 : 2 }).a2'],
        ['const [⟪a⟫, b] = c«2»', 'const [, b] = c2'],
        [
            "case 1: return 'c'\n‹default: return 'd'\n›}«2»",
            "case 1: return 'c'\ndefault: return 'd'\n}2",
        ],
        ['[a‹,›\n// b\n c«2»]', '[a,\n// b\n c2]'],
        ['f(‹a, ›)«2»', 'f(a, )2'],
        ['[, 1‹, 2›]«2»', '[, 1, 2]2'],
        ["c: $saw('‹d›\n«b: $sine()\n»a: 1", "c: $saw('d\nb: $sine()\na: 1"],
        ["f('[‹, ›')«2»", "f('[, ')2"],
        // Code that goes on from a value, and a comma that is in no list.
        ['f({ fm: ‹a(1)›⟪b()⟫«.c(2)» })', 'f({ fm: a(1).c(2) })'],
        ['f({ fm: ‹x›⟪y⟫« + 2» })', 'f({ fm: x + 2 })'],
        ['const c = a⟪.b(1)⟫«, d = 2»\nb: c', 'const c = a, d = 2\nb: c'],
        ['a: b⟪.c(1)⟫«,»\nd: e', 'a: b,\nd: e'],
    ])('%s is just as it was, %s', (marked, before) => {
        expect(leftOf(marked)).toBe(before);
    });
});
