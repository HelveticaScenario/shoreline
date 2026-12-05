import { expect, test, vi } from 'vitest';
import type * as vscode from 'vscode';
import { completionsWhileTyping } from './completionsWhileTyping';

vi.mock(
    'vscode',
    async () =>
        await import('@codingame/monaco-vscode-api/vscode/vs/workbench/api/common/extHostTypes'),
);
const { CompletionItem, CompletionList, Position, Range } =
    await import('vscode');

/** A document, and what is asked about a place in it. */
function ask(text: string, column: number, line = 0) {
    const doc = {
        lineAt: (n: number) => {
            const lines = doc.text.split('\n');
            if (n >= lines.length) {
                throw new Error('Illegal value for `line`');
            }
            return { text: lines[n] };
        },
        get lineCount() {
            return doc.text.split('\n').length;
        },
        text,
        version: 1,
    };
    const token = { isCancellationRequested: false };
    const position = new Position(line, column);
    const asked: string[] = [];
    return {
        asked,
        /** Types `more` at the end, as an answer is on its way. */
        type(more: string) {
            doc.text += more;
            doc.version++;
        },
        rewrite(next: string) {
            doc.text = next;
            doc.version++;
        },
        token,
        run: (
            answer: (
                n: number,
            ) => vscode.CompletionItem[] | vscode.CompletionList | null,
        ) =>
            completionsWhileTyping(
                doc as unknown as vscode.TextDocument,
                position,
                {} as vscode.CompletionContext,
                token as vscode.CancellationToken,
                () => {
                    asked.push(doc.text);
                    return answer(asked.length);
                },
            ),
    };
}

test('typing on while a list is on its way asks again, at the same place', async () => {
    const at = ask('a: x.', 5);
    const items = new CompletionList([new CompletionItem('lpf')], true);
    const result = await at.run((n) => {
        if (n < 3) {
            at.type('lp'[n - 1]);
            return null;
        }
        return items;
    });
    expect(result).toBe(items);
    expect(at.asked).toEqual(['a: x.', 'a: x.l', 'a: x.lp']);
});

test.each([
    ['a list', (items: vscode.CompletionItem[]) => new CompletionList(items)],
    ['an array', (items: vscode.CompletionItem[]) => items],
])('ranges in %s are in the text the editor asked about', async (_, of) => {
    const at = ask("f('/w", 5);
    const path = new CompletionItem('/wavs/a.wav');
    path.range = new Range(0, 3, 0, 7);
    const word = new CompletionItem('wavs');
    word.range = {
        inserting: new Range(0, 4, 0, 5),
        replacing: new Range(0, 4, 0, 7),
    };
    await at.run((n) => {
        if (n === 1) {
            at.type('av');
            return null;
        }
        return of([path, word]);
    });
    expect(path.range).toEqual(new Range(0, 3, 0, 5));
    expect(word.range).toEqual({
        inserting: new Range(0, 4, 0, 5),
        replacing: new Range(0, 4, 0, 5),
    });
});

test('a range ends no earlier than the place asked about', async () => {
    const at = ask('a: x.', 5);
    const item = new CompletionItem('lpf');
    item.range = new Range(0, 5, 0, 6);
    await at.run((n) => {
        if (n === 1) {
            at.type('lpf');
            return null;
        }
        return [item];
    });
    expect(item.range).toEqual(new Range(0, 5, 0, 5));
});

test('a range that ends on another line keeps its end', async () => {
    const at = ask('a: x.\nnext', 5);
    const item = new CompletionItem('lpf');
    item.range = new Range(0, 5, 1, 4);
    await at.run((n) => {
        if (n === 1) {
            at.rewrite('a: x.lpf\nnext');
            return null;
        }
        return [item];
    });
    expect(item.range).toEqual(new Range(0, 5, 1, 4));
});

test('no answer about unchanged text is the answer', async () => {
    const at = ask('a: x.', 5);
    expect(await at.run(() => null)).toBeNull();
    expect(at.asked).toHaveLength(1);
});

test('a cancelled list is not asked for again', async () => {
    const at = ask('a: x.', 5);
    expect(
        await at.run(() => {
            at.type('l');
            at.token.isCancellationRequested = true;
            return null;
        }),
    ).toBeNull();
    expect(at.asked).toHaveLength(1);
});

test('a change before the caret ends it', async () => {
    const at = ask('a: x.', 5);
    expect(
        await at.run(() => {
            at.rewrite('b');
            return null;
        }),
    ).toBeNull();
    expect(at.asked).toHaveLength(1);
});

test('losing the line ends it', async () => {
    const at = ask('a: x\nb: y.', 5, 1);
    expect(
        await at.run(() => {
            at.rewrite('a: x');
            return null;
        }),
    ).toBeNull();
    expect(at.asked).toHaveLength(1);
});
