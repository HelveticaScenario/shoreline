import { describe, expect, test } from 'vitest';
import type { SourceSpan } from '@shoreline/lang';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { PrettierConfig } from '../../shared/ipcTypes';
import { formatChangedStatements, formatShorelineText } from '../formatting';

const CONFIG: PrettierConfig = { printWidth: 80, semi: true };
const ADDED = "pwm: $slider('pwm', 0, -5, 5)";

function format(
    text: string,
    spans: readonly SourceSpan[],
    config: PrettierConfig = {},
): Promise<string> {
    return formatChangedStatements(
        text,
        spans,
        resolvePrettierOptions({ ...CONFIG, ...config }),
    );
}

/** `text` with the statement holding the added control formatted. */
function formatAdded(
    text: string,
    config: PrettierConfig = {},
): Promise<string> {
    const start = text.search(/pwm:/);
    return format(text, [{ end: start + ADDED.length, start }], config);
}

/** What Format Document prints for the same patch. */
function formatDocument(text: string, config: PrettierConfig = {}) {
    return formatShorelineText(
        text,
        resolvePrettierOptions({ ...CONFIG, ...config }),
    );
}

describe('formatChangedStatements', () => {
    test('a statement over lines stays over lines', async () => {
        const out = await formatAdded(
            `$pulse('a3', {\n  width: 2,\n  sync: 4, ${ADDED}\n}).track();`,
        );
        expect(out).toBe(
            `$pulse('a3', {\n  width: 2,\n  sync: 4,\n  ${ADDED},\n}).track();`,
        );
    });

    test('a nested statement keeps its indentation', async () => {
        expect(
            await formatAdded(
                `function f() {\n    $pulse('a3', {\n        width: 2, ${ADDED}\n    }).track();\n}`,
                { tabWidth: 4 },
            ),
        ).toBe(
            `function f() {\n    $pulse('a3', {\n        width: 2,\n        ${ADDED},\n    }).track();\n}`,
        );
    });

    test('a nested statement breaks where Format Document breaks it', async () => {
        const text = `if (a) {\n  if (b) {\n    $pulse('a3', { width: 2, ${ADDED} }).out()\n  }\n}`;
        for (const printWidth of [60, 64, 66, 67, 68, 69, 70, 71]) {
            expect(await formatAdded(text, { printWidth })).toBe(
                await formatDocument(text, { printWidth }),
            );
        }
    });

    test('tabs and trailing commas follow the options', async () => {
        const options = {
            printWidth: 40,
            trailingComma: 'none' as const,
            useTabs: true,
        };
        const out = await formatAdded(
            `function f() {\n\tconst s = $pulse('a3', { width: 2.5, ${ADDED} });\n}`,
            options,
        );
        expect(out).toBe(
            `function f() {\n\tconst s = $pulse('a3', {\n\t\twidth: 2.5,\n\t\t${ADDED}\n\t});\n}`,
        );
    });

    test('keeps the comments in the statement', async () => {
        const out = await formatAdded(
            `$pulse('a3', {\n  sync: 4, // note\n  width: 1 /* x */, ${ADDED}\n}).track();`,
        );
        expect(out).toBe(
            `$pulse('a3', {\n  sync: 4, // note\n  width: 1 /* x */,\n  ${ADDED},\n}).track();`,
        );
    });

    test('formats only the statement', async () => {
        expect(
            await formatAdded(
                `const   a  =  1\n$pulse('a3', {width: 2.5, ${ADDED}}).track()\nconst   b  =  2`,
            ),
        ).toBe(
            `const   a  =  1\n$pulse('a3', { width: 2.5, ${ADDED} }).track();\nconst   b  =  2`,
        );
    });

    test.each(['out', 'bass$2'])('a track named %s keeps it', async (label) => {
        expect(
            await formatAdded(
                `${label}: $saw('c3').lpf($pulse('a3', { width: 2, ${ADDED}})).plate().wet(1)`,
            ),
        ).toBe(
            `${label}: $saw('c3')\n  .lpf($pulse('a3', { width: 2, ${ADDED} }))\n  .plate().wet(1);`,
        );
    });

    test('a track in a block keeps its indentation', async () => {
        expect(
            await formatAdded(
                `{\n  out: $pulse('a3', {width: 2.5, ${ADDED}}).track()\n}`,
            ),
        ).toBe(`{\n  out: $pulse('a3', { width: 2.5, ${ADDED} }).track();\n}`);
    });

    test.each([
        [
            `do { $pulse('a3', {width: 2, ${ADDED}}).track() } while (false)`,
            `do {\n  $pulse('a3', { width: 2, ${ADDED} }).track();\n} while (false);`,
        ],
        [
            `switch (1) { case 1: $pulse('a3', {width: 2, ${ADDED}}).track() }`,
            `switch (1) {\n  case 1:\n    $pulse('a3', { width: 2, ${ADDED} }).track();\n}`,
        ],
        [
            `throw $pulse('a3', {width: 2, ${ADDED}})`,
            `throw $pulse('a3', { width: 2, ${ADDED} });`,
        ],
    ])(
        'a statement that shares its lines is formatted whole: %s',
        async (text, want) => {
            expect(await formatAdded(text)).toBe(want);
        },
    );

    test('a statement on the line of another stays as it is', async () => {
        const text = 'f( 1 ); g( 2 )';
        for (const at of [0, 8]) {
            expect(await format(text, [{ end: at, start: at }])).toBe(text);
        }
    });

    test('a statement whose semicolon the next one needs stays as it is', async () => {
        expect(
            await format(
                'f( 1 );\n[2].map( g );\nh( 3 );',
                [
                    { end: 0, start: 0 },
                    { end: 22, start: 22 },
                ],
                { semi: false },
            ),
        ).toBe('f( 1 );\n[2].map( g );\nh(3)');
    });

    test('a statement inside another that is formatted is formatted with it', async () => {
        const text = 'function f( ) {\n    g( 1 )\n}\n';
        expect(
            await format(text, [
                { end: 9, start: 9 },
                { end: 20, start: 20 },
            ]),
        ).toBe('function f() {\n  g(1);\n}\n');
    });

    test('a statement far to the right still has 20 columns', async () => {
        const indent = ' '.repeat(70);
        expect(
            await format(`{\n${indent}f( aaaaaa, bbbbb )\n}`, [
                { end: 73, start: 73 },
            ]),
        ).toBe(`{\n${indent}f(aaaaaa, bbbbb);\n}`);
    });

    test('a statement in a case keeps its indentation', async () => {
        expect(
            await formatAdded(
                `switch (1) {\n    case 1:\n        $pulse( {${ADDED}} );\n}`,
            ),
        ).toBe(`switch (1) {\n    case 1:\n        $pulse({ ${ADDED} });\n}`);
    });

    test('CRLF stays CRLF', async () => {
        const out = await formatAdded(
            `f( 1 )\r\n{\r\n  $pulse('a3', {\r\n  width: 2, // note\r\n${ADDED}\r\n}).track();\r\n}\r\n`,
        );
        expect(out).toBe(
            `f( 1 )\r\n{\r\n  $pulse('a3', {\r\n    width: 2, // note\r\n    ${ADDED},\r\n  }).track();\r\n}\r\n`,
        );
    });

    test('a statement that does not parse stays as it is', async () => {
        const text = `$pulse('a3', {   width: 2.5, ${ADDED} }).track(\n$noise('white').track();`;
        expect(await formatAdded(text)).toBe(text);
    });

    test('a statement beside an unfinished regex is formatted', async () => {
        const text = "const  a  =  1\n$saw('a|3').track(/gain: 2 })\n";
        expect(await format(text, [{ end: 3, start: 3 }])).toBe(
            "const a = 1;\n$saw('a|3').track(/gain: 2 })\n",
        );
    });

    test('a statement holding a template over lines is formatted with what holds it', async () => {
        const text = `function f() {\n  $pulse('a3', {   ${ADDED} }).track(\`a\nb\`);\n}`;
        expect(await formatAdded(text)).toBe(
            `function f() {\n  $pulse('a3', { ${ADDED} }).track(\`a\nb\`);\n}`,
        );
    });

    test('several statements are formatted and the rest are not', async () => {
        const text = 'a( 1 )\nb( 2 )\nc( 3 )\nd( 4 )';
        expect(
            await format(text, [
                { end: 1, start: 1 },
                { end: 22, start: 14 },
            ]),
        ).toBe('a(1);\nb( 2 )\nc(3);\nd(4);');
    });

    test('a span outside every statement changes nothing', async () => {
        const text = 'a( 1 )\n\n\n// end\n';
        expect(await format(text, [{ end: 8, start: 8 }])).toBe(text);
    });

    test('quotes follow the options', async () => {
        expect(
            await formatAdded(
                `const s = $pulse('a3', { width: 2,   sync: 4, ${ADDED} })`,
                { quotes: 'backtick' },
            ),
        ).toBe(
            'const s = $pulse(`a3`, { width: 2, sync: 4, pwm: $slider(`pwm`, 0, -5, 5) });',
        );
    });

    test.each([
        [true, `  .delay('1/8', { feedback: 3 }).wet(2)\n  .plate().wet(1)\n`],
        [
            false,
            `  .delay('1/8', { feedback: 3 })\n  .wet(2)\n  .plate()\n  .wet(1)\n`,
        ],
    ])('wetOnSameLine: %s', async (wetOnSameLine, want) => {
        expect(
            await formatAdded(
                `$pulse('a3', { width: 2, ${ADDED} }).lpf('800hz').delay('1/8', { feedback: 3 }).wet(2).plate().wet(1).track()`,
                { printWidth: 60, wetOnSameLine },
            ),
        ).toContain(want);
    });
});
