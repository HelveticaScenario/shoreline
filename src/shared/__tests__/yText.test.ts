import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { replaceInText } from '../yText';

/** The docs of two performers that both have `source`, and who can undo. */
function pairOf(source: string) {
    const [mine, theirs] = [new Y.Doc(), new Y.Doc()].map((doc) => {
        const text = doc.getText('content');
        return { doc, text, undo: new Y.UndoManager(text) };
    });
    mine.text.insert(0, source);
    mine.undo.clear();
    const sync = () => {
        Y.applyUpdate(theirs.doc, Y.encodeStateAsUpdate(mine.doc), 'remote');
        Y.applyUpdate(mine.doc, Y.encodeStateAsUpdate(theirs.doc), 'remote');
    };
    sync();
    theirs.undo.clear();
    return { mine, sync, theirs };
}

describe('replacing in a shared text', () => {
    it('keeps what someone else deleted after it on that side', () => {
        const { mine, sync, theirs } = pairOf('{ gate: 1, pw: 2 }');
        theirs.text.delete(9, 7);
        sync();
        replaceInText(mine.text, 8, 1, '15');
        sync();
        expect(mine.text.toJSON()).toBe('{ gate: 15 }');
        theirs.undo.undo();
        sync();
        expect(mine.text.toJSON()).toBe('{ gate: 15, pw: 2 }');
    });

    it('keeps it there when the rest is typed after the first key', () => {
        const { mine, sync, theirs } = pairOf('{ gate: 1, pw: 2 }');
        theirs.text.delete(9, 7);
        sync();
        replaceInText(mine.text, 8, 1, '1');
        replaceInText(mine.text, 9, 0, '5');
        replaceInText(mine.text, 10, 0, '0');
        sync();
        theirs.undo.undo();
        sync();
        expect(theirs.text.toJSON()).toBe('{ gate: 150, pw: 2 }');
        expect(mine.text.toJSON()).toBe('{ gate: 150, pw: 2 }');
        mine.undo.undo();
        expect(mine.text.toJSON()).toBe('{ gate: 1, pw: 2 }');
    });

    it('keeps it there also after what someone else wrote', () => {
        const { mine, sync, theirs } = pairOf('{ gate: 1, pw: 2 }');
        theirs.text.delete(9, 7);
        sync();
        replaceInText(mine.text, 9, 0, '5');
        sync();
        theirs.undo.undo();
        sync();
        expect(mine.text.toJSON()).toBe('{ gate: 15, pw: 2 }');
    });

    it('puts the start of a word right before the rest of it', () => {
        const { mine, sync, theirs } = pairOf('a: 1\nb: 2\nc: 3');
        theirs.text.delete(5, 5);
        sync();
        replaceInText(mine.text, 5, 0, 'x');
        sync();
        theirs.undo.undo();
        sync();
        expect(mine.text.toJSON()).toBe('a: 1\nb: 2\nxc: 3');
    });

    it.each([
        ['a comment mark', 'a: 1\nb: 2\nc: 3', 'b: 2\n', '// ', '// c: 3'],
        [
            'what is put in front of a line',
            'a\n  .b()\n  .c()',
            '  .b()\n',
            '  .d()',
            '  .d()  .c()',
        ],
        [
            'a call around it',
            "[$a(1), $saw('c')]",
            '$a(1), ',
            '$abs(',
            "$abs($saw('c')]",
        ],
        ['an operator', '$a(5, x)', '5, ', '2 * ', '2 * x)'],
    ])(
        'puts %s right before the code it is for',
        (_, source, gone, added, line) => {
            const { mine, sync, theirs } = pairOf(source);
            const at = source.indexOf(gone);
            theirs.text.delete(at, gone.length);
            sync();
            replaceInText(mine.text, at, 0, added);
            sync();
            theirs.undo.undo();
            sync();
            expect(mine.text.toJSON()).toBe(source.slice(0, at) + gone + line);
        },
    );

    it('puts a method after the code that it was typed after', () => {
        const { mine, sync, theirs } = pairOf('a: $b().c().d()');
        theirs.text.delete(7, 4);
        sync();
        replaceInText(mine.text, 7, 0, '.e(');
        sync();
        theirs.undo.undo();
        sync();
        expect(mine.text.toJSON()).toBe('a: $b().e(.c().d()');
    });

    it('goes after what it replaces', () => {
        const { mine, sync, theirs } = pairOf("$saw('c')");
        replaceInText(mine.text, 0, 9, '$noise()');
        sync();
        replaceInText(theirs.text, 8, 0, '.amp(2)');
        sync();
        mine.undo.undo();
        sync();
        expect(theirs.text.toJSON()).toBe("$saw('c').amp(2)");
    });

    it.each([
        ['adds', 1, 0, 'XY', 'aXYbc'],
        ['deletes', 1, 1, '', 'ac'],
        ['replaces', 0, 2, 'X', 'Xc'],
        ['replaces the end', 1, 2, 'X', 'aX'],
        ['does nothing', 1, 0, '', 'abc'],
    ])('%s', (_, start, length, added, left) => {
        const { mine } = pairOf('abc');
        replaceInText(mine.text, start, length, added);
        expect(mine.text.toJSON()).toBe(left);
    });

    it('puts text where it is asked to after any other edits', () => {
        const { mine, sync, theirs } = pairOf('abcdef');
        let expected = 'abcdef';
        const edits = [
            [3, 1, 'X'],
            [4, 0, 'Y'],
            [1, 2, ''],
            [1, 0, 'Z'],
            [2, 0, 'W'],
            [6, 0, 'V'],
            [0, 3, 'UT'],
            [2, 1, 'S'],
        ] as const;
        for (const [i, [start, length, added]] of edits.entries()) {
            const { text } = i % 3 === 0 ? theirs : mine;
            replaceInText(text, start, length, added);
            expected =
                expected.slice(0, start) +
                added +
                expected.slice(start + length);
            sync();
            expect(mine.text.toJSON()).toBe(expected);
            expect(theirs.text.toJSON()).toBe(expected);
        }
    });
});
