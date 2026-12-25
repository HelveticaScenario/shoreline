import { describe, expect, test } from 'vitest';
import { LineIndex, V8LineIndex } from '@shoreline/lang';

const U2028 = '\u2028';
const U2029 = '\u2029';

/** The text of each line, without its line break. */
function linesOf(index: LineIndex): string[] {
    const lines: string[] = [];
    let line = 0;
    while (true) {
        const start = index.offsetAt(line, 0);
        const end = index.offsetAt(line, Infinity);
        if (index.positionAt(start).line !== line) {
            return lines;
        }
        lines.push(index.text.slice(start, end));
        line++;
    }
}

describe('LineIndex', () => {
    test.each([
        ['', ['']],
        ['a', ['a']],
        ['a\nb', ['a', 'b']],
        ['a\r\nb', ['a', 'b']],
        ['a\rb', ['a', 'b']],
        ['\n\r\n\r', ['', '', '', '']],
        ['a\n\rb', ['a', '', 'b']],
        ['a\r\r\nb', ['a', '', 'b']],
        ['a\n', ['a', '']],
        [`a${U2028}b${U2029}c\nd`, [`a${U2028}b${U2029}c`, 'd']],
        ['a\u0085b\u000bc\fd', ['a\u0085b\u000bc\fd']],
        ['😀\né', ['😀', 'é']],
    ])('%j', (text, expected) => {
        expect(linesOf(new LineIndex(text))).toEqual(expected);
    });

    test('offsets inside a line round-trip', () => {
        const text = `a😀${U2028}b\r\ncd\re\n`;
        const lines = new LineIndex(text);
        for (let offset = 0; offset <= text.length; offset++) {
            if (text.startsWith('\r\n', offset - 1)) {
                continue;
            }
            const { line, character } = lines.positionAt(offset);
            expect(lines.offsetAt(line, character), `${offset}`).toBe(offset);
        }
    });

    test('a position past a line stops before its line break', () => {
        const lines = new LineIndex('ab\ncd\r\nef\rgh');
        expect([0, 1, 2, 3].map((line) => lines.offsetAt(line, 99))).toEqual([
            2, 5, 9, 12,
        ]);
    });

    test('positions outside the text land at its start or end', () => {
        const lines = new LineIndex('ab\ncd');
        expect(lines.offsetAt(-1, 5)).toBe(0);
        expect(lines.offsetAt(0, -5)).toBe(0);
        expect(lines.offsetAt(1, -5)).toBe(3);
        expect(lines.offsetAt(2, 0)).toBe(5);
        expect(lines.positionAt(-3)).toEqual({ character: 0, line: 0 });
        expect(lines.positionAt(99)).toEqual({ character: 2, line: 1 });
    });
});

describe('V8LineIndex', () => {
    const text = `a${U2028}b${U2029}c\r\nd\re\nf`;

    test('U+2028 and U+2029 end a line too', () => {
        expect(linesOf(new V8LineIndex(text))).toEqual([
            'a',
            'b',
            'c',
            'd',
            'e',
            'f',
        ]);
    });

    test('its lines are the ones V8 reports', () => {
        // Line breaks between the six throws, each reached by its own number.
        const breaks = [U2028, U2029, '\r\n', '\r', '\n', ''];
        const source = breaks
            .map((end, i) => `if (n === ${i}) throw new Error();${end}`)
            .join('');
        const lines = new V8LineIndex(source);
        const run = new Function('n', source);
        const reported = breaks.map((_, n) => {
            try {
                run(n);
            } catch (error) {
                const at = /<anonymous>:(\d+):(\d+)/.exec(
                    (error as Error).stack ?? '',
                );
                // The function's header takes the first two lines.
                return {
                    character: Number(at?.[2]) - 1,
                    line: Number(at?.[1]) - 3,
                };
            }
            return null;
        });
        let at = -1;
        expect(reported).toEqual(
            breaks.map(() => {
                at = source.indexOf('new Error', at + 1);
                return lines.positionAt(at);
            }),
        );
    });
});
