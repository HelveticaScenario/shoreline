import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TextModel } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/model/textModel';
import type * as vscode from 'vscode';
import {
    NO_CANCEL,
    PATCH,
    PATCH_TEXT,
    editor,
    openPatch,
    running,
    server,
    settled,
    start,
} from './clientHarness';
import { OPEN_DOCS_COMMAND } from '../../../../../shared/languageTooling';
import { writeHoldingWidths } from '../../../../session/literalWidths';
import { createMiddleware } from '../middleware';
import { CONTENT_MODIFIED, Refusal } from './fakeLanguageServer';
import { fakeVscode } from './fakeVscode';

const { CancellationTokenSource, MarkdownString, Position } = fakeVscode.module;

const diagnosticRequests = () =>
    server.methods().filter((method) => method === 'textDocument/diagnostic');

describe('diagnostics', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    const ask = (token: vscode.CancellationToken) => {
        vi.useFakeTimers();
        const next = vi.fn(() => ({ items: [], kind: 'full' }));
        const answer = createMiddleware(editor.monaco).provideDiagnostics!(
            openPatch(),
            undefined,
            token,
            next as never,
        );
        return { answer, next };
    };

    test('are asked for 120 ms after the request', async () => {
        const { answer, next } = ask(NO_CANCEL as vscode.CancellationToken);
        await vi.advanceTimersByTimeAsync(119);
        expect(next).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(next).toHaveBeenCalledOnce();
        expect(await answer).toEqual({ items: [], kind: 'full' });
    });

    test('are not asked for once typing cancels the request', async () => {
        const typing = new CancellationTokenSource();
        const { answer, next } = ask(typing.token);
        const refused = expect(answer).rejects.toThrow();
        await vi.advanceTimersByTimeAsync(60);
        typing.cancel();
        await vi.advanceTimersByTimeAsync(200);
        await refused;
        expect(next).not.toHaveBeenCalled();
    });

    test('are asked for once after a burst of typing', async () => {
        const document = openPatch();
        start();
        await running();
        await vi.waitFor(() => expect(diagnosticRequests()).toHaveLength(1));
        server.received.length = 0;
        for (const letter of 'abc') {
            fakeVscode.type(document, letter);
        }
        await vi.waitFor(() => expect(diagnosticRequests()).toHaveLength(1));
        await settled();
        expect(diagnosticRequests()).toHaveLength(1);
    });
});

test('completions the text outran are asked for again', async () => {
    const document = openPatch();
    start();
    await running();
    let asked = 0;
    server.answers.set('textDocument/completion', () => {
        if (++asked === 1) {
            fakeVscode.type(document, '$s');
            return CONTENT_MODIFIED;
        }
        const range = {
            end: { character: 2, line: 0 },
            start: { character: 0, line: 0 },
        };
        return {
            isIncomplete: false,
            items: [{ label: '$saw', textEdit: { newText: '$saw', range } }],
        };
    });
    const { items } = await fakeVscode
        .provider('CompletionItem')
        .provideCompletionItems(document, new Position(0, 0), NO_CANCEL, {
            triggerCharacter: undefined,
            triggerKind: 0,
        });
    expect(asked).toBe(2);
    expect(items.map((i: vscode.CompletionItem) => [i.label, i.range])).toEqual(
        [['$saw', new fakeVscode.module.Range(0, 0, 0, 0)]],
    );
});

describe('inlay hints', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    const HINTS = [{ label: '._cv' }];

    const patchModel = () =>
        editor.monaco.editor.getModel(editor.monaco.Uri.parse(PATCH))!;

    /** The open patch, with one connection asking for its hints, which
     *  `answerWith` gives. */
    const opened = () => {
        openPatch();
        const { provideInlayHints } = createMiddleware(editor.monaco);
        const document = {
            uri: patchModel().uri,
            get version() {
                return patchModel().getVersionId();
            },
        };
        return (answerWith: () => unknown = () => HINTS) => {
            const next = vi.fn(answerWith);
            const source = new CancellationTokenSource();
            const answered = vi.fn();
            const answer = Promise.resolve(
                provideInlayHints!(
                    document as never,
                    {} as never,
                    source.token as never,
                    next as never,
                ),
            );
            void answer.then(answered, answered);
            return { answer, answered, cancel: () => source.cancel(), next };
        };
    };

    /** Puts `text` over `length` characters of the first line. */
    const edit = (text: string, from = 0, length = 0) =>
        patchModel().applyEdits([
            {
                range: {
                    endColumn: from + length + 1,
                    endLineNumber: 1,
                    startColumn: from + 1,
                    startLineNumber: 1,
                },
                text,
            },
        ]);

    test('for the text shown are given at once', async () => {
        expect(await opened()().answer).toBe(HINTS);
    });

    test.each([
        ['are for', HINTS],
        ['failed on', null],
    ])('that %s text since changed are never given', async (_name, hints) => {
        const { answer, answered, cancel } = opened()(() => {
            edit(' ');
            return hints;
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(answered).not.toHaveBeenCalled();
        cancel();
        await expect(answer).rejects.toThrow();
    });

    describe('after a control writes a literal', () => {
        beforeEach(() => {
            vi.useFakeTimers();
        });

        /** The open patch, showing hints for its text. */
        const hinted = async () => {
            const request = opened();
            await request().answer;
            return request;
        };

        /** Puts `note` over the patch's note, as a control does. */
        const write = (note: string) => {
            const at = patchModel().getValue().indexOf("'c");
            writeHoldingWidths(
                patchModel(),
                [],
                'local',
                [{ end: at + 4, start: at, text: note }],
                () => edit(note, at, 4),
            );
        };

        test('are asked for once the code has rested', async () => {
            const request = await hinted();
            write("'c3'");
            vi.advanceTimersByTime(800);
            expect(request().next).toHaveBeenCalledOnce();
        });

        test('are left as they are until then', async () => {
            const request = await hinted();
            write("'c3'");
            vi.advanceTimersByTime(30);
            const { cancel, next } = request();
            await vi.advanceTimersByTimeAsync(769);
            cancel();
            await vi.advanceTimersByTimeAsync(5000);
            expect(next).not.toHaveBeenCalled();
        });

        test('are asked for in the end when nothing asks again', async () => {
            const request = await hinted();
            write("'c3'");
            vi.advanceTimersByTime(30);
            const { next } = request();
            await vi.advanceTimersByTimeAsync(470);
            write("'c4'");
            await vi.advanceTimersByTimeAsync(799);
            expect(next).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(next).toHaveBeenCalledOnce();
        });

        test.each([
            ['since', ["'c3'", ' ']],
            ['between two writes', ["'c3'", ' ', "'c4'"]],
        ])(
            'are asked for at once when the user has typed %s',
            async (_name, edits) => {
                const request = await hinted();
                for (const text of edits) {
                    if (text === ' ') {
                        edit(text);
                    } else {
                        write(text);
                    }
                    vi.advanceTimersByTime(30);
                }
                expect(request().next).toHaveBeenCalledOnce();
            },
        );

        test.each<
            [string, (request: ReturnType<typeof opened>) => Promise<void>]
        >([
            [
                'the first request was cancelled',
                async (request) => {
                    const { answer, cancel } = request();
                    cancel();
                    await answer;
                },
            ],
            [
                'the first request failed',
                async (request) => {
                    await request(() => null).answer;
                },
            ],
            [
                'the editor has shown another tab since',
                async (request) => {
                    const model = patchModel() as unknown as TextModel;
                    const view = model.onBeforeAttached();
                    await request().answer;
                    model.onBeforeDetached(view);
                },
            ],
        ])(
            'are asked for at once with none on screen, as %s',
            async (_name, before) => {
                const request = opened();
                await before(request);
                write("'c3'");
                expect(request().next).toHaveBeenCalledOnce();
            },
        );
    });
});

describe('docs links run only the docs command', () => {
    const docs = () => new MarkdownString('[$lpf](command:shoreline.openDocs)');
    const trusted = { enabledCommands: [OPEN_DOCS_COMMAND] };
    const middleware = () => createMiddleware(editor.monaco);
    const document = {} as vscode.TextDocument;
    const at = new Position(0, 0);

    test('in a hover', async () => {
        const hover = await middleware().provideHover!(
            document,
            at,
            NO_CANCEL as never,
            () => ({ contents: [docs()] }) as never,
        );
        expect((hover!.contents[0] as vscode.MarkdownString).isTrusted).toEqual(
            trusted,
        );
    });

    test('in a completion list', async () => {
        const list = await middleware().provideCompletionItem!(
            { lineAt: () => ({ text: '' }), lineCount: 1, version: 1 } as never,
            at,
            {} as never,
            NO_CANCEL as never,
            () => [{ documentation: docs(), label: '$lpf' }] as never,
        );
        const [item] = list as vscode.CompletionItem[];
        expect((item.documentation as vscode.MarkdownString).isTrusted).toEqual(
            trusted,
        );
    });

    test('in a resolved completion', async () => {
        const item = await middleware().resolveCompletionItem!(
            { label: '$lpf' },
            NO_CANCEL as never,
            () => ({ documentation: docs(), label: '$lpf' }),
        );
        expect(
            (item!.documentation as vscode.MarkdownString).isTrusted,
        ).toEqual(trusted);
    });

    test('in signature help, for the call and each parameter', async () => {
        const help = await middleware().provideSignatureHelp!(
            document,
            at,
            {} as never,
            NO_CANCEL as never,
            () =>
                ({
                    signatures: [
                        {
                            documentation: docs(),
                            label: '$lpf(input, cutoff)',
                            parameters: [
                                { documentation: docs(), label: 'input' },
                            ],
                        },
                    ],
                }) as never,
        );
        const [signature] = help!.signatures;
        expect(
            [
                signature.documentation,
                signature.parameters[0].documentation,
            ].map((doc) => (doc as vscode.MarkdownString).isTrusted),
        ).toEqual([trusted, trusted]);
    });
});

describe('edits', () => {
    const bass = {
        end: { character: 4, line: 0 },
        start: { character: 0, line: 0 },
    };
    const edits = [{ newText: 'lead', range: bass }];
    const edit = { changes: { [PATCH]: edits } };

    /** The patch, open in an editor, with a client running on it. */
    const opened = async () => {
        const model = editor.addModel(PATCH, PATCH_TEXT);
        const document = fakeVscode.openDocument(PATCH, PATCH_TEXT);
        start();
        await running();
        return { document, model };
    };

    describe('a rename', () => {
        const rename = (
            document: vscode.TextDocument,
            token: unknown = NO_CANCEL,
        ) =>
            fakeVscode
                .provider('Rename')
                .provideRenameEdits(
                    document,
                    new Position(0, 2),
                    'lead',
                    token,
                );
        /** The rename asked of the middleware alone, while `token` says. */
        const renameAlone = (
            token: vscode.CancellationToken,
            next: () => unknown,
        ) =>
            createMiddleware(editor.monaco).provideRenameEdits!(
                openPatch(),
                new Position(0, 2),
                'lead',
                token,
                next as never,
            );
        const at = { column: 3, lineNumber: 1 };

        test('answered for the text on screen is applied', async () => {
            const { document } = await opened();
            server.answers.set('textDocument/rename', () => edit);
            const answered = await rename(document);
            expect(answered.entries()).toHaveLength(1);
            expect(editor.messages).toEqual([]);
        });

        test('answered for an old version is dropped, and says so', async () => {
            const { document, model } = await opened();
            server.answers.set('textDocument/rename', () => {
                model.type(0, ' ');
                return edit;
            });
            const answered = await rename(document);
            expect(answered.entries()).toEqual([]);
            expect(editor.messages).toEqual([
                {
                    message:
                        'The code changed, so nothing was renamed. Rename again.',
                    position: at,
                },
            ]);
        });

        test('refused shows why where it was asked for', async () => {
            const { document } = await opened();
            server.answers.set(
                'textDocument/rename',
                () => new Refusal('"lead" is already a track'),
            );
            const answered = await rename(document);
            expect(answered.entries()).toEqual([]);
            expect(editor.messages).toEqual([
                { message: '"lead" is already a track', position: at },
            ]);
        });

        test('with no answer says nothing was renamed', async () => {
            const { document } = await opened();
            const answered = await rename(document);
            expect(answered.entries()).toEqual([]);
            expect(editor.messages).toEqual([
                { message: 'Nothing was renamed', position: at },
            ]);
        });

        const cancelled = () => {
            const source = new CancellationTokenSource();
            source.cancel();
            return source.token;
        };

        test('cancelled before its answer comes applies nothing and says nothing', async () => {
            expect(await renameAlone(cancelled(), () => edit)).toBeNull();
            expect(editor.messages).toEqual([]);
        });

        test('cancelled before its refusal comes says nothing', async () => {
            await expect(
                renameAlone(cancelled(), () => {
                    throw new Error('"lead" is already a track');
                }),
            ).rejects.toThrow();
            expect(editor.messages).toEqual([]);
        });
    });

    describe('a code action', () => {
        const codeActions = (document: vscode.TextDocument) =>
            fakeVscode
                .provider('CodeActions')
                .provideCodeActions(
                    document,
                    new fakeVscode.module.Range(0, 0, 0, 0),
                    { diagnostics: [], triggerKind: 1 },
                    NO_CANCEL,
                );
        const RENAME = {
            arguments: [PATCH, 0, 0],
            command: 'shoreline.renameAtPosition',
            title: 'Rename',
        };
        const ACTION = {
            command: RENAME,
            edit,
            title: 'Extract to a variable',
        };
        /** Picks `action` from the menu, as the editor runs it. */
        const pick = (action: vscode.CodeAction) => {
            const { arguments: args, command } = action.command!;
            editor.runCommand(command, ...JSON.parse(JSON.stringify(args)));
        };

        test('edits the version it was made for, then runs its command', async () => {
            const { document, model } = await opened();
            server.answers.set('textDocument/codeAction', () => [ACTION]);
            const [action] = await codeActions(document);
            expect(action.edit).toBeUndefined();
            pick(action);
            expect(model.text()).toBe("lead: $saw('c2')\n");
            expect(fakeVscode.executedCommands).toEqual([
                ['shoreline.renameAtPosition', PATCH, 0, 0],
            ]);
        });

        test('is one undo step between the typing around it', async () => {
            const { document, model } = await opened();
            server.answers.set('textDocument/codeAction', () => [
                {
                    edit: {
                        changes: {
                            [PATCH]: [
                                {
                                    newText: 'lead',
                                    range: {
                                        end: { character: 5, line: 0 },
                                        start: { character: 1, line: 0 },
                                    },
                                },
                            ],
                        },
                    },
                    title: 'Rename',
                },
            ]);
            model.type(0, 'x');
            fakeVscode.type(document, 'x');
            const [action] = await codeActions(document);
            pick(action);
            model.type(model.text().length, 'y');
            expect(model.text()).toBe("xlead: $saw('c2')\ny");
            const undone = [1, 2, 3].map(() => {
                model.undo();
                return model.text();
            });
            expect(undone).toEqual([
                "xlead: $saw('c2')\n",
                "xbass: $saw('c2')\n",
                PATCH_TEXT,
            ]);
        });

        test('picked after the text changed does nothing, and says so', async () => {
            const { document, model } = await opened();
            server.answers.set('textDocument/codeAction', () => [ACTION]);
            const [action] = await codeActions(document);
            model.type(PATCH_TEXT.length, ' ');
            pick(action);
            expect(model.text()).toBe(`${PATCH_TEXT} `);
            expect(fakeVscode.executedCommands).toEqual([]);
            expect(editor.messages).toEqual([
                {
                    message:
                        'The code changed, so this action no longer fits. Open the menu again.',
                    position: { column: 1, lineNumber: 1 },
                },
            ]);
        });

        test('answered for an old version is not offered', async () => {
            const { document, model } = await opened();
            server.answers.set('textDocument/codeAction', () => {
                model.type(0, ' ');
                return [ACTION];
            });
            expect(await codeActions(document)).toEqual([]);
        });

        test('on another document is not offered', async () => {
            const { document } = await opened();
            server.answers.set('textDocument/codeAction', () => [
                { ...ACTION, edit: { changes: { 'file:///b.mts': edits } } },
            ]);
            expect(await codeActions(document)).toEqual([]);
        });

        test('that is only a command is offered as it is', async () => {
            const { document } = await opened();
            server.answers.set('textDocument/codeAction', () => [RENAME]);
            const offered = await codeActions(document);
            expect(
                offered.map(({ command, title }: vscode.Command) => [
                    title,
                    command,
                ]),
            ).toEqual([['Rename', 'shoreline.renameAtPosition']]);
        });
    });
});
