import { describe, expect, test } from 'vitest';
import {
    DIAGNOSTIC_CODES,
    backtickedPattern,
    isInvalidPatternQuote,
    parseShoreline,
    walkAst,
} from '@shoreline/lang';
import { errorsIn } from './errorsIn';
import { lower } from './spanMapChecks';

describe('a pattern in plain quotes', () => {
    test.each<[string, string[]]>([
        [`$"0 0"`, ['"0 0"']],
        [`$'0 0'`, [`'0 0'`]],
        [`$'it\\'s'`, [`'it\\'s'`]],
        [`$'\${x} \`y\`'`, [`'\${x} \`y\`'`]],
        [`$''.fast(2)`, [`''`]],
        [`f($'a', $"b")`, [`'a'`, `"b"`]],
        [`$('x')`, []],
        ['$`x`', []],
        [`x ? $ : 'x'`, []],
        [`a.$('x')`, []],
        [`"$'x'"`, []],
        ["`$'x'`", []],
        [`// $'x'`, []],
    ])('%s holds the quoted patterns %j', (source, expected) => {
        const { program, recovered } = parseShoreline(source, {
            cache: false,
        });
        expect(recovered).toBe(false);
        const found: string[] = [];
        walkAst(program, (node) => {
            if (isInvalidPatternQuote(node)) {
                expect(source.slice(node.start, node.end)).toBe(
                    `$${node.rawString}`,
                );
                found.push(node.rawString);
            }
        });
        expect(found).toEqual(expected);
    });

    test.each([`$ 'x'`, `a$'x'`, `$x'y'`])('%s is no pattern', (source) => {
        expect(parseShoreline(source, { cache: false }).recovered).toBe(true);
    });

    test.each([
        ["$'c e g'", '$`c e g`'],
        ['$"c e"', '$`c e`'],
        ["$''", '$``'],
        ["$'a\\'b'", "$`a'b`"],
        ['$"a\\"b"', '$`a"b`'],
        ["$'b`c${d}'", '$`b\\`c\\${d}`'],
        ["$'x\\\\'", '$`x\\\\`'],
        ["$'x\\n'", '$`x\\n`'],
    ])('%s is written %s with backticks', (source, expected) => {
        const { program, recovered } = parseShoreline(source, {
            cache: false,
        });
        expect(recovered).toBe(false);
        const written: string[] = [];
        walkAst(program, (node) => {
            if (isInvalidPatternQuote(node)) {
                written.push(backtickedPattern(node));
            }
        });
        expect(written).toEqual([expected]);
    });

    test.each([
        [
            "kick: $tr909.kick($'0 0'.fast(2))",
            "$'0 0'",
            "Patterns use backticks: write $`0 0`, or call $('0 0').",
        ],
        [
            'kick: $saw($"c")',
            '$"c"',
            'Patterns use backticks: write $`c`, or call $("c").',
        ],
    ])('is an error: %s', (source, text, message) => {
        expect(errorsIn(source)).toEqual([
            [text, DIAGNOSTIC_CODES.PATTERN_QUOTE, message],
        ]);
    });

    test('is lowered as the pattern it stands for', () => {
        const source = "$sine($'c e')";
        expect(lower(source, 'runtime').code).toBe(
            '__sl_void("$sine", 0, () => ($sine($`c e`)));',
        );
        expect(lower(source, 'check').code).toBe(
            '__sl_void($sine($`c e`));\nexport {};\n',
        );
    });
});
