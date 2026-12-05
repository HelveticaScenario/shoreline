import { describe, expect, test, vi } from 'vitest';
// First, so that its mocks reach what the rest import.
import {
    PATCH,
    dispose,
    editor,
    openPatch,
    running,
    server,
    settled,
    start,
    stopped,
} from './clientHarness';
import { docsPageUri } from '../../../../../shared/dsl/docsIndex';
import {
    DOCS_EXAMPLE_ROOT,
    OPEN_DOCS_COMMAND,
    PLACE_CURSOR_COMMAND,
    RENAME_AT_POSITION_COMMAND,
} from '../../../../../shared/languageTooling';
import { registerCommand } from '../../../../keybindings/commands';
import { SHOW_DOCS_COMMAND } from '../../../docsCommand';
import { activeLanguageClient, definitionAtViaLsp } from '../languageClient';
import { main } from './fakeLanguageServer';
import { fakeVscode } from './fakeVscode';

const PROVIDERS = {
    registerCodeActionsProvider: 1,
    registerCompletionItemProvider: 1,
    registerDefinitionProvider: 1,
    registerHoverProvider: 1,
    registerRenameProvider: 1,
};

const initializes = () =>
    server.methods().filter((method) => method === 'initialize');

describe('the connection', () => {
    test('reaches the server and registers each provider once', async () => {
        openPatch();
        start();
        await running();
        await vi.waitFor(() =>
            expect(server.urisOf('textDocument/didOpen')).toEqual([PATCH]),
        );
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
    });

    test('reopens after a crash, with each provider registered once and documents reopened', async () => {
        openPatch();
        start();
        await running();
        const firstClient = activeLanguageClient();

        server.received.length = 0;
        server.crash();
        await stopped();
        server.handPort('reconnect');
        await running();
        await vi.waitFor(() =>
            expect(server.urisOf('textDocument/didOpen')).toEqual([PATCH]),
        );

        expect(activeLanguageClient()).not.toBe(firstClient);
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
    });

    test('moves to a port that arrives before the old one is seen to close', async () => {
        openPatch();
        start();
        await running();
        server.handPort('reconnect');
        await vi.waitFor(() =>
            expect(server.urisOf('textDocument/didOpen')).toEqual([
                PATCH,
                PATCH,
            ]),
        );
        await running();
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
    });

    test('a request in flight fails when the server dies', async () => {
        openPatch();
        start();
        await running();
        server.silent = true;
        const pending = activeLanguageClient()!.sendRequest('test/wait');
        await vi.waitFor(() => expect(server.methods()).toContain('test/wait'));
        server.crash();
        await expect(pending).rejects.toThrow();
    });

    test('a server that dies while it starts leaves room for the next', async () => {
        openPatch();
        server.silent = true;
        start();
        await vi.waitFor(() =>
            expect(server.methods()).toContain('initialize'),
        );
        server.crash();
        await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
        server.silent = false;
        server.handPort('reconnect');
        await running();
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
    });

    test('a server that never answers does not hold up the next client', async () => {
        server.silent = true;
        start();
        await vi.waitFor(() =>
            expect(server.methods()).toContain('initialize'),
        );
        dispose();
        server.silent = false;
        start();
        await running();
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
    });

    test('a client started as the last is disposed waits for it to let go', async () => {
        start();
        await running();
        dispose();
        start();
        await running();
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
        expect(fakeVscode.highestCount('Hover')).toBe(1);
    });

    test('disposing unregisters everything, and starting again registers it once', async () => {
        start();
        await running();
        dispose();
        await stopped();
        expect(fakeVscode.registeredCounts()).toEqual({});
        expect(editor.commandIds()).toEqual([]);
        expect(
            editor.open(docsPageUri({ name: '$lpf', symbolType: 'module' })),
        ).toBe(false);
        start();
        await running();
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
        expect(editor.commandIds().sort()).toEqual(
            [
                'shoreline.applyCodeAction',
                OPEN_DOCS_COMMAND,
                PLACE_CURSOR_COMMAND,
                RENAME_AT_POSITION_COMMAND,
            ].sort(),
        );
    });

    test('disposing before the port arrives opens no connection', async () => {
        const asked: string[] = [];
        main.connect = (id) => asked.push(id);
        start();
        await vi.waitFor(() => expect(asked).toHaveLength(1));
        dispose();
        server.handPort(asked[0]);
        main.connect = (id) => server.handPort(id);
        start();
        await running();
        expect(initializes()).toHaveLength(1);
    });

    test('disposing as the port arrives lets the next client start', async () => {
        const arrived = new Promise<void>((resolve) => {
            main.connect = (id) => {
                server.handPort(id);
                resolve();
            };
        });
        start();
        await arrived;
        dispose();
        start();
        await running();
        expect(fakeVscode.registeredCounts()).toEqual(PROVIDERS);
        expect(initializes()).toHaveLength(1);
    });

    test("ignores another window's port", async () => {
        let another: MessagePort | null = null;
        main.connect = (id) => {
            another = server.handPort('another');
            server.handPort(id);
        };
        start();
        await running();
        await settled();
        expect(initializes()).toHaveLength(1);
        expect(server.isOpen(another!)).toBe(true);
    });
});

describe('definitionAtViaLsp', () => {
    const SONG = "bass: $saw('c2')\nlead: bass\n";
    /** A link to the second `bass` of the song, wherever `targetUri` is. */
    const target = (targetUri: string) => {
        const range = {
            end: { character: 10, line: 1 },
            start: { character: 6, line: 1 },
        };
        return [{ targetRange: range, targetSelectionRange: range, targetUri }];
    };
    /** Asks where the name at line 2, column 7 of the patch is declared. */
    const ask = async (links: unknown) => {
        const { model } = editor.addModel(PATCH, SONG);
        start();
        await running();
        server.answers.set('textDocument/definition', () => links);
        return definitionAtViaLsp(model, { column: 7, lineNumber: 2 });
    };

    test('asks for nothing while there is no server', async () => {
        const { model } = editor.addModel(PATCH, SONG);
        expect(
            await definitionAtViaLsp(model, { column: 1, lineNumber: 1 }),
        ).toEqual({ definition: null, docs: false });
        expect(server.received).toEqual([]);
    });

    test('finds a name declared in an open patch', async () => {
        const found = await ask(target(PATCH));
        expect(found.docs).toBe(false);
        expect(found.definition?.model.uri.toString()).toBe(PATCH);
        expect([found.definition?.start, found.definition?.end]).toEqual([
            23, 27,
        ]);
    });

    test.each([
        ['no declaration', null, { definition: null, docs: false }],
        [
            'a docs page',
            target(docsPageUri({ name: '$saw', symbolType: 'module' })),
            { definition: null, docs: true },
        ],
        [
            'a document with no model',
            target(`${DOCS_EXAMPLE_ROOT}0.mts`),
            { definition: null, docs: false },
        ],
    ])('answers %s', async (_, links, expected) => {
        expect(await ask(links)).toEqual(expected);
    });
});

test('going to a documented name opens its docs page', () => {
    const shown: unknown[] = [];
    registerCommand(SHOW_DOCS_COMMAND, (target) => {
        shown.push(target);
    });
    start();
    const target = { name: 'Poly<Signal>', symbolType: 'type' } as const;
    expect(editor.open(docsPageUri(target))).toBe(true);
    expect(shown).toEqual([target]);
    expect(editor.open(PATCH)).toBe(false);
});
