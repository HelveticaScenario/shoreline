import { expect, test } from 'vitest';
import type {
    Diagnostic,
    Hover,
    Range,
    TextEdit,
    WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import schemas from '@modular/core/schemas.json';
import { executePatchScript } from '../../main/dsl/executor';
import { client, startClient } from './sharedClient';

let opened = 0;

startClient();

function open(text: string): string {
    const uri = `file:///patch-line-breaks-${opened++}.sl`;
    client.open(uri, text, 1);
    return uri;
}

/** Offset of a position, counting lines as Monaco does. */
function monacoOffset(text: string, line: number, character: number): number {
    const lines = text.split(/\r\n|\r|\n/);
    expect(line).toBeLessThan(lines.length);
    expect(character).toBeLessThanOrEqual(lines[line].length);
    let offset = 0;
    for (let i = 0; i < line; i++) {
        offset += lines[i].length;
        offset += text.startsWith('\r\n', offset) ? 2 : 1;
    }
    return offset + character;
}

function textIn(text: string, { end, start }: Range): string {
    return text.slice(
        monacoOffset(text, start.line, start.character),
        monacoOffset(text, end.line, end.character),
    );
}

function applyAsMonaco(text: string, edits: readonly TextEdit[]): string {
    return [...edits]
        .sort(
            (a, b) =>
                b.range.start.line - a.range.start.line ||
                b.range.start.character - a.range.start.character,
        )
        .reduce((out, { newText, range: { end, start } }) => {
            const from = monacoOffset(text, start.line, start.character);
            const to = monacoOffset(text, end.line, end.character);
            return out.slice(0, from) + newText + out.slice(to);
        }, text);
}

// U+2028 and U+2029 end a `//` comment, but not a line in the editor.
const HEADS: [string, string][] = [
    ['U+2028 in a comment', '// a\u2028// b\n'],
    ['U+2029 in a comment', '// a\u2029// b\n'],
    ['U+2028 in a block comment', '/* a\u2028b */\n'],
    ['U+2028 in a string', "const s = 'a\u2028b'\n"],
    ['CRLF', '// a\r\n'],
    ['CR', '// a\r'],
];

test.each(HEADS)(
    '%s: a ranged edit changes the text it names',
    async (_name, head) => {
        const uri = open(`${head}const n = 1\nbass:   $saw(n)\n`);
        client.notify('textDocument/didChange', {
            contentChanges: [
                {
                    range: {
                        end: { character: 11, line: 1 },
                        start: { character: 10, line: 1 },
                    },
                    text: '22',
                },
            ],
            textDocument: { uri, version: 2 },
        });
        const edits = await client.request<TextEdit[]>(
            'textDocument/formatting',
            {
                options: { insertSpaces: true, tabSize: 4 },
                textDocument: { uri },
            },
        );
        expect(
            applyAsMonaco(`${head}const n = 22\nbass:   $saw(n)\n`, edits),
        ).toMatch(/const n = 22\nbass: \$saw\(n\)\n$/);
        client.close(uri);
    },
);

test.each(HEADS)('%s: rename edits the name', async (_name, head) => {
    const source = `${head}const n = 1\nbass: $saw(n)`;
    const uri = open(source);
    const edit = await client.request<WorkspaceEdit>('textDocument/rename', {
        newName: 'note',
        position: { character: 6, line: 1 },
        textDocument: { uri },
    });
    const [change] = edit.documentChanges as { edits: TextEdit[] }[];
    expect(applyAsMonaco(source, change.edits)).toBe(
        `${head}const note = 1\nbass: $saw(note)`,
    );
    client.close(uri);
});

test.each(HEADS)(
    '%s: an error is on the name it is about',
    async (_name, head) => {
        const source = `${head}bass: $saw(1)\nlead: $saw(1).nope()`;
        const uri = open(source);
        const { items } = await client.request<{ items: Diagnostic[] }>(
            'textDocument/diagnostic',
            { textDocument: { uri } },
        );
        const errors = items.filter((d) => d.severity === 1);
        expect(errors.map(({ range }) => textIn(source, range))).toEqual([
            'nope',
        ]);
        client.close(uri);
    },
);

test.each(HEADS)('%s: hover reads the name under it', async (_name, head) => {
    const source = `${head}const n = 1\nbass: $saw(n)`;
    const uri = open(source);
    const hover = await client.request<Hover | null>('textDocument/hover', {
        position: { character: 8, line: 2 },
        textDocument: { uri },
    });
    expect(textIn(source, hover!.range!)).toBe('$saw');
    client.close(uri);
});

test.each(HEADS)(
    '%s: a control that ran is where it is written',
    async (_name, head) => {
        const source = `${head}const n: number = 1\nkick: $sine($slider('freq', 1, 0, 5))`;
        const result = await client.compile(source);
        if (result.status !== 'ok') {
            throw new Error(JSON.stringify(result));
        }
        const { sliders } = executePatchScript(result.compiled, schemas, {
            sampleRate: 48_000,
        });
        expect(sliders.map((s) => s.sourceLocation)).toMatchObject([
            { column: 13, line: 3 },
        ]);
    },
);
