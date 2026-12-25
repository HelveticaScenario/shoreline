import { describe, expect, test } from 'vitest';
import {
    BINDING_MESSAGES,
    buildScopes,
    findControlCalls,
    isIdentifier,
    isInlineBindingExpression,
    isTrackStatement,
    parseShoreline,
    walkAst,
    type ParseResult,
} from '@shoreline/lang';

const parse = (source: string): ParseResult =>
    parseShoreline(source, { cache: false });

/** Each statement's track name or type, with `*` after a broken one's. */
function outline({ program }: ParseResult): string[] {
    return program.body.map(
        (node) =>
            (isTrackStatement(node) ? node.name.value : node.type) +
            (node.loose ? '*' : ''),
    );
}

/** Each broken statement's text, its underlined text and its message. */
function brokenTexts({
    broken,
    source,
}: ParseResult): [string, string, string][] {
    return broken.map(({ diagnostic, end, start }) => [
        source.slice(start, end),
        source.slice(diagnostic.start, diagnostic.end),
        diagnostic.message,
    ]);
}

/** The text of every `:=` outside a broken statement. */
function bindings({ program, source }: ParseResult): string[] {
    const found: string[] = [];
    for (const statement of program.body.filter((node) => !node.loose)) {
        walkAst(statement, (node) => {
            if (isInlineBindingExpression(node)) {
                found.push(source.slice(node.start, node.end));
            }
        });
    }
    return found;
}

const UNFINISHED = 'This statement is unfinished';
const LEAD = 'lead: $saw(seq := $`c e`).amp($perc(seq))';

test('a patch is recovered exactly when it has broken statements', () => {
    expect(parse('kick: $saw(1)')).toMatchObject({
        broken: [],
        recovered: false,
    });
    const source = 'kick: $saw(';
    const { broken, diagnostics, recovered } = parse(source);
    expect(recovered).toBe(true);
    expect(broken).toEqual([
        { diagnostic: diagnostics[0], end: source.length, start: 0 },
    ]);
});

describe('a broken statement leaves the ones around it whole', () => {
    test.each<[string, string[], [string, string]]>([
        ['kick: $sine(220', ['kick*'], ['220', UNFINISHED]],
        ['kick: $sine(', ['kick*'], ['(', UNFINISHED]],
        ['const x = $sine(', ['VariableDeclaration*'], ['(', UNFINISHED]],
        ['const x =', ['VariableDeclaration*'], ['=', UNFINISHED]],
        [
            'const x: { a: number',
            ['VariableDeclaration*', 'BlockStatement*'],
            ['number', UNFINISHED],
        ],
        ['kick: $saw(1).', ['kick*'], ['.', UNFINISHED]],
        ['kick: $saw(1).amp($perc(', ['kick*'], ['(', UNFINISHED]],
        [
            'kick: $saw(1))',
            ['kick*', 'EmptyStatement*'],
            [')', 'Unexpected token'],
        ],
        ['kick: $cycle(`c e)', ['kick*'], ['c e)', 'Unterminated template']],
        ["kick: $wavs('a)", ['kick*'], ["'a)", 'Unterminated string constant']],
        ['kick: $saw({ a: 1, ', ['kick*'], [',', UNFINISHED]],
        ['kick: $saw(a b)', ['kick*'], ['b', 'Unexpected token']],
        ['kick: $sine(1 // note', ['kick*'], ['1', UNFINISHED]],
        [
            'function f() {\n  return $sine(\n}',
            ['FunctionDeclaration*'],
            ['}', 'Unexpected token'],
        ],
        [
            'function f() {\n  return 1',
            ['FunctionDeclaration*'],
            ['1', UNFINISHED],
        ],
        ['if (x) {', ['IfStatement*'], ['{', UNFINISHED]],
    ])('%s', (text, looseNodes, [underlined, message]) => {
        const before = [
            'const f = <T>(a: { n: T }, b?: number): T => a.n',
            'interface V { a: number; b: string }',
            'bass: $saw(note := $`c`).amp($perc(note))',
        ].join('\n');
        const whole = ['VariableDeclaration', 'TSInterfaceDeclaration', 'bass'];
        const wholeBindings = ['note := $`c`', 'seq := $`c e`'];

        const between = parse(`${before}\n${text}\n${LEAD}`);
        expect(between.recovered).toBe(true);
        expect(outline(between)).toEqual([...whole, ...looseNodes, 'lead']);
        expect(brokenTexts(between)).toEqual([
            [`${text}\n`, underlined, message],
        ]);
        expect(bindings(between)).toEqual(wholeBindings);

        const last = parse(`${before}\n${LEAD}\n${text}`);
        expect(outline(last)).toEqual([...whole, 'lead', ...looseNodes]);
        expect(brokenTexts(last)).toEqual([[text, underlined, message]]);
        expect(bindings(last)).toEqual(wholeBindings);

        const first = parse(`${text}\n${before}\n${LEAD}`);
        expect(outline(first)).toEqual([...looseNodes, ...whole, 'lead']);
        expect(brokenTexts(first)).toEqual([
            [`${text}\n`, underlined, message],
        ]);
        expect(bindings(first)).toEqual(wholeBindings);
    });

    test.each<[string, string, string]>([
        ['export type ', 'type', UNFINISHED],
        ['export abstract', 'abstract', UNFINISHED],
        ['namespace N { export namespace', 'namespace', UNFINISHED],
        ['namespace N {\n  export type \n}', '}', 'Unexpected token'],
        ['@dec class D { @dec ; }', '}', 'Unexpected token'],
        ['const c = class { @dec ; }', '}', 'Unexpected token'],
    ])(
        'broken types and decorators leave the track above whole: %j',
        (text, underlined, message) => {
            const result = parse(`${LEAD}\n${text}`);
            expect(brokenTexts(result)).toEqual([[text, underlined, message]]);
            expect(bindings(result)).toEqual(['seq := $`c e`']);
        },
    );

    test('several broken statements each have their own error', () => {
        const result = parse(
            `kick: $sine(\n${LEAD}\nhat: $noise(.\nbass: $saw(seq)\nconst x = `,
        );
        expect(outline(result)).toEqual([
            'kick*',
            'lead',
            'hat*',
            'bass',
            'VariableDeclaration*',
        ]);
        expect(result.diagnostics).toEqual(
            result.broken.map(({ diagnostic }) => diagnostic),
        );
        expect(brokenTexts(result).map(([text]) => text)).toEqual([
            'kick: $sine(\n',
            'hat: $noise(.\n',
            'const x = ',
        ]);
    });

    test('statements around a broken one keep their text and place', () => {
        const source = `const f = (a: { n: number }) => a.n\nkick: $sine(220\n${LEAD}`;
        const { body } = parse(source).program;
        expect(body.map(({ end, start }) => source.slice(start, end))).toEqual([
            'const f = (a: { n: number }) => a.n',
            'kick: $sine(220\n',
            LEAD,
        ]);
        expect(body.map(({ loc }) => loc?.start)).toEqual([
            { column: 0, line: 1 },
            { column: 0, line: 2 },
            { column: 0, line: 3 },
        ]);
    });

    test.each([['\r'], ['\u2028'], ['\u2029']])(
        'a broken statement is on its own line after %j',
        (lineBreak) => {
            const { body } = parse(`a: 1${lineBreak}kick: $saw(`).program;
            expect(body[1].loc?.start).toEqual({ column: 0, line: 2 });
        },
    );

    test('a name in any alphabet starts the next statement', () => {
        const result = parse('kick: $saw(\nüber: $sine(1)\nкик: $sine(2)');
        expect(outline(result)).toEqual(['kick*', 'über', 'кик']);
    });

    test('names resolve across a broken statement', () => {
        const { program } = parse(
            'const seq = $`c`\nkick: $sine(\nbass: $saw(seq)',
        );
        const scopes = buildScopes(program);
        const resolved: (string | undefined)[] = [];
        walkAst(program.body.at(-1)!, (node) => {
            if (isIdentifier(node) && node.name === 'seq') {
                resolved.push(scopes.resolve(node)?.kind);
            }
        });
        expect(resolved).toEqual(['const']);
    });
});

describe('where a broken statement ends', () => {
    test.each<[string, string, string[]]>([
        [
            'a line that does not parse is part of it',
            'kick: $saw(\nb c\nbass: $sine(1)',
            ['kick: $saw(\nb c\n'],
        ],
        [
            'an indented line is part of it',
            'kick: $saw(\n  bass: $sine(1)\nlead: $saw(2)',
            ['kick: $saw(\n  bass: $sine(1)\n'],
        ],
        [
            'a line in a comment is part of it',
            'kick: $saw(\n/*\nbass: $sine(1)\n*/\nlead: $saw(2)',
            ['kick: $saw(\n/*\nbass: $sine(1)\n*/\n'],
        ],
        [
            'a statement may start with a keyword',
            'kick: $saw(\nconst x = 1',
            ['kick: $saw(\n'],
        ],
        [
            'lines end at CRLF too',
            'kick: $saw(\r\nbass: $sine(1)',
            ['kick: $saw(\r\n'],
        ],
        [
            'it starts after the statement before it on its line',
            'a(); b(\nbass: $sine(1)',
            ['b(\n'],
        ],
        [
            'a bad character after a statement leaves that statement whole',
            'kick: $saw(1)\n§\nbass: $sine(1)',
            ['§\n'],
        ],
        [
            'so does an open comment',
            'kick: $saw(1)\n/* bass: $sine(1)',
            ['/* bass: $sine(1)'],
        ],
        [
            'an open comment ends with its line',
            'kick: $saw(1)\n/* note\nbass: $sine(1)\nlead: $saw(2)',
            ['/* note\n'],
        ],
        ...['/', '(', '[', '+', '-', '*', 'in', '/ a note', '[a, b] ='].map(
            (text): [string, string, string[]] => [
                `\`${text}\` on a line of its own leaves the statement above whole`,
                `kick: $saw(1)\n${text}\nbass: $sine(1)`,
                [`${text}\n`],
            ],
        ),
        [
            'an indented `/` leaves the chain above whole',
            'kick: $saw(1)\n    .lpf(3)\n    /\nbass: $sine(1)',
            ['    /\n'],
        ],
        [
            'a `/` that ends the text leaves the statement above whole',
            'kick: $saw(1)\n/',
            ['/'],
        ],
        [
            'lines that go on with a statement are part of it',
            'kick: $saw(1)\n+ $saw(2)\n- $saw(\nbass: $sine(1)',
            ['- $saw(\n'],
        ],
        [
            'and stay so when it is broken above them',
            'kick: $saw(\n+ 1\nbass: $sine(1)',
            ['kick: $saw(\n+ 1\n'],
        ],
        ...[
            ['a stray backslash', '\\'],
            ['a number run into a word', '2x'],
            ['a number with no digits', '0x'],
            ['a bad escape in a string', "'\\xzz'"],
            ['a bad escape in a name', '$set\\Tempo(120)'],
        ].map(([what, text]): [string, string, string[]] => [
            `${what} leaves the statement before it whole`,
            `kick: $saw(1)\n${text}\nbass: $sine(1)`,
            [`${text}\n`],
        ]),
        ...[
            'kick: $saw(440hz)',
            "kick: $wavs('a)",
            'kick: $cycle(`c e)',
            'kick: /[a',
            'kick: 0x',
            'kick: `~ §',
            'kick: $saw(a b, /[/*`]/)',
            "kick: $saw(a b) // don't `",
        ].map((text): [string, string, string[]] => [
            `a commented-out track stays a comment after ${text}`,
            `${text}\n/*\nbass: $sine(1)\npad: $sine(2)\n*/\n${LEAD}`,
            [`${text}\n/*\nbass: $sine(1)\npad: $sine(2)\n*/\n`],
        ]),
        [
            'a line of a template is part of it',
            'kick: $cycle($`\nc\ne\n`.slow(\nbass: $cycle($`c e`)',
            ['kick: $cycle($`\nc\ne\n`.slow(\n'],
        ],
        [
            'a line inside a template’s `${` is part of it',
            'kick: f(`${\na\n}`, `b${`\nc`}`\nbass: $sine(1)',
            ['kick: f(`${\na\n}`, `b${`\nc`}`\n'],
        ],
        [
            'two templates left open each end with their line',
            'kick: $cycle($`c\nhat: $cycle($`d\nbass: $sine(1)',
            ['kick: $cycle($`c\n', 'hat: $cycle($`d\n'],
        ],
        [
            'each of two broken tracks in a row is its own',
            'kick: $saw(\nhat$drums: $noise(.\nbass: $sine(1)',
            ['kick: $saw(\n', 'hat$drums: $noise(.\n'],
        ],
        [
            'a declaration after a broken track is its own',
            'kick: $saw(\nconst x = $sine(\nbass: $sine(1)',
            ['kick: $saw(\n', 'const x = $sine(\n'],
        ],
        [
            'a word the next line would join to is on its own',
            'let\nbass: $sine(1)',
            ['let\n'],
        ],
        [
            'a track with no value yet is on its own',
            'kick:\n\nbass: $sine(1)',
            ['kick:\n\n'],
        ],
        [
            'a template left open reaches no further than the next statement',
            'kick: $cycle(`c e\nbass: $cycle(`c e`)',
            ['kick: $cycle(`c e\n'],
        ],
    ])('%s', (_, source, expected) => {
        expect(brokenTexts(parse(source)).map(([text]) => text)).toEqual(
            expected,
        );
    });

    test('every comment is found once', () => {
        const source = [
            '// a',
            'kick: $saw(1) // b',
            '/* c */ bass: $saw( // d',
            '// e',
            'lead: $saw(/* f */ 2)',
            '// g',
        ].join('\n');
        const { comments } = parse(source);
        expect(comments.map((c) => c.value.trim())).toEqual(
            'abcdefg'.split(''),
        );
        expect(comments.map((c) => c.loc?.start.line)).toEqual([
            1, 2, 3, 3, 4, 5, 6,
        ]);
    });
});

describe('what a broken statement still holds', () => {
    test('`:=`, quoted patterns and calls', () => {
        const source = "kick: $saw(seq := $slider(1, 0, 5), $'c e',";
        const [kick] = parse(source).program.body;
        const types = new Map<string, string>();
        walkAst(kick, (node) => {
            types.set(node.type, source.slice(node.start, node.end));
        });
        expect(types.get('InlineBindingExpression')).toBe(
            'seq := $slider(1, 0, 5)',
        );
        expect(types.get('InvalidPatternQuote')).toBe("$'c e'");
        expect(kick.loose).toBe(true);
    });

    test('control calls, beside those of whole statements', () => {
        const source = [
            'kick: $saw($slider(1, 0, 5))',
            'broken: $sine($slider(2, 0,',
            'lead: $saw(220)',
        ].join('\n');
        const sliders = findControlCalls(parse(source).program).map(
            ({ call }) => source.slice(call.start, call.end).trim(),
        );
        expect(sliders).toEqual(['$slider(1, 0, 5)', '$slider(2, 0,']);
    });

    test('a track keeps its label', () => {
        const [track] = parse('S_kick$2m: $saw(').program.body;
        expect(track).toMatchObject({
            label: {
                parsed: { channel: 2, mono: true, state: { solo: true } },
                raw: 'S_kick$2m',
            },
            loose: true,
            name: { value: 'kick' },
            prefix: { end: 2, start: 0 },
            suffix: { end: 9, start: 7 },
        });
    });
});

describe('the underline of a syntax error', () => {
    test.each([
        ['yield 1\nbass: $sine(1)', '1'],
        ['const x = 1 2\nbass: $sine(1)', '2'],
        ['kick: $saw(1) ~\n\n// note\nbass: $sine(1)', '~'],
        ['kick: $saw(1) +\n\n// note\nbass: $sine(1)', '+'],
        ['kick: $saw(name other)\nbass: $sine(1)', 'other'],
        ['kick: 1_\nbass: $sine(1)', '_'],
        ['kick: $saw(/[/\nbass: $sine(1)', '[/'],
        ['const \u{1F600} = 1\nbass: $sine(1)', '\u{1F600}'],
        ['kick: $saw(', '('],
        ['interface A { m(, x: T): T }', ','],
        ['type A = (, x: T) => T', ','],
        ['/*', '/*'],
        ['kick: $sine(0x ,1)', '0x'],
        ['kick: $saw(\\ )', '\\'],
        ['const x = "\\u{110000}"\nbass: $sine(1)', '110000'],
        ['const r = /x modifier (/', 'x'],
        ['const r = /x in an ambient context must be (/', 'x'],
    ])('%j stays on its own token', (source, expected) => {
        expect(brokenTexts(parse(source)).map(([, text]) => text)).toEqual([
            expected,
        ]);
    });
});

test.each([
    'interface := 5',
    'enum := 5',
    'const a := 1',
    'let a: T := 1',
    'f(a? := 1)',
    'f((a := 1) => 2)',
    'f((a: T := 1) => 2)',
    'f((b, a := 1) => 2)',
    'f(([a := 1]) => 2)',
    'f(async (a := 1) => 2)',
    'function f(a := 1) {}',
    'const { a := 1 } = x',
    'class A { x := 1 }',
    'for (a := 1 of b) {}',
    '(a := 1) = 2',
    'f(:= 1)',
])('%s: what `:=` is for', (source) => {
    expect(brokenTexts(parse(`${source}\n${LEAD}`))).toEqual([
        [`${source}\n`, ':=', BINDING_MESSAGES.NOT_A_NAME],
    ]);
});

test('text that ends in a regex and an open comment is read', () => {
    expect(parse('}async/*\n/').broken).toHaveLength(1);
});

test('a label may repeat inside a branch that is an arrow function', () => {
    const { program, recovered } = parse(
        'y = c ? (T => { k: k: x }) : 1\n// :=',
    );
    expect(recovered).toBe(false);
    expect(program.body).toHaveLength(1);
});

test('a branch left open after a repeated label is unfinished', () => {
    expect(brokenTexts(parse('c?(T=>{k:k:x\n// :='))).toEqual([
        ['c?(T=>{k:k:x\n// :=', 'x', UNFINISHED],
    ]);
});
