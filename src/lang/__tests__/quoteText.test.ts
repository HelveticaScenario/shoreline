import { propertyKey, quoteFreely, quoteText } from '../quoteText';
import { describe, expect, test } from 'vitest';

describe('quoteFreely', () => {
    test('keeps the preferred quote when the path does not hold it', () => {
        expect(quoteFreely('/wavs/kick.wav', "'")).toBe("'/wavs/kick.wav'");
        expect(quoteFreely('/wavs/kick.wav', '"')).toBe('"/wavs/kick.wav"');
    });

    test('switches to the other quote when the path holds only the preferred one', () => {
        expect(quoteFreely("/wavs/don't.wav", "'")).toBe(`"/wavs/don't.wav"`);
        expect(quoteFreely('/wavs/say "hi".wav', '"')).toBe(
            `'/wavs/say "hi".wav'`,
        );
    });

    test('uses a template literal when the path holds both plain quotes', () => {
        expect(quoteFreely(`/wavs/it's "a".wav`, "'")).toBe(
            '`/wavs/it\'s "a".wav`',
        );
        expect(quoteFreely(`/wavs/it's "a".wav`, '"')).toBe(
            '`/wavs/it\'s "a".wav`',
        );
    });

    test('keeps the preferred quote and escapes it when the path holds all three', () => {
        expect(quoteFreely('/wavs/it\'s "a" `b`.wav', "'")).toBe(
            "'/wavs/it\\'s \"a\" `b`.wav'",
        );
        expect(quoteFreely('/wavs/it\'s "a" ${b}.wav', '"')).toBe(
            '"/wavs/it\'s \\"a\\" ${b}.wav"',
        );
    });

    test('in a template literal, a path holding a backtick or ${ takes a plain quote', () => {
        expect(quoteFreely('/wavs/`b`.wav', '`')).toBe("'/wavs/`b`.wav'");
        expect(quoteFreely("/wavs/${'b'}.wav", '`')).toBe(
            '"/wavs/${\'b\'}.wav"',
        );
    });

    test('a template literal escapes backticks and ${ when the path holds every quote', () => {
        expect(quoteFreely('/wavs/\'"`${x}.wav', '`')).toBe(
            '`/wavs/\'"\\`\\${x}.wav`',
        );
    });

    test('a backslash before ${ in a template literal stays a backslash', () => {
        expect(quoteFreely('/a\'"\\${b}.wav', '`')).toBe(
            '`/a\'"\\\\\\${b}.wav`',
        );
    });

    test('escapes backslashes', () => {
        expect(quoteFreely('/wavs/a\\b.wav', "'")).toBe("'/wavs/a\\\\b.wav'");
    });

    test('the result evaluates back to the path', () => {
        for (const path of [
            "/a'b.wav",
            '/a"b.wav',
            `/a'b"c.wav`,
            '/a\\b.wav',
            '/a`${b}`.wav',
            '/a\'b"c`d${e}.wav',
            '/a\\${b}.wav',
            '/a\'"\\${b}.wav',
            '/a\'"`\\${b}\\`.wav',
        ]) {
            for (const q of ["'", '"', '`']) {
                // eslint-disable-next-line no-new-func
                expect(new Function(`return ${quoteFreely(path, q)}`)()).toBe(
                    path,
                );
            }
        }
    });
});

test.each([
    ['a\nb', "'a\\nb'"],
    ['a\rb', "'a\\rb'"],
    ['a\r\nb', "'a\\r\\nb'"],
])('line breaks in %j are escaped', (text, expected) => {
    expect(quoteText(text, "'")).toBe(expected);
});

test.each([
    ['freq', '`', 'freq'],
    ['a-b', "'", "'a-b'"],
    ['a-b', '"', '"a-b"'],
    ['a-b', '`', "'a-b'"],
])('the property key %s in %s quotes is %s', (key, quote, expected) => {
    expect(propertyKey(key, quote)).toBe(expected);
});
