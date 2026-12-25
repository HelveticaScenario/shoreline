import { describe, expect, test, vi } from 'vitest';
import type * as vscode from 'vscode';
import { DOCS_EXAMPLE_ROOT } from '../../../../../shared/languageTooling';
import {
    NO_CANCEL,
    initialized,
    running,
    server,
    settled,
    start,
} from './clientHarness';
import { docsDocumentsMiddleware } from '../docsDocuments';
import { fakeVscode } from './fakeVscode';

const example = (n: number) => `${DOCS_EXAMPLE_ROOT}${n}.mts`;

describe('docs examples', () => {
    const hover = (document: vscode.TextDocument) =>
        fakeVscode
            .provider('Hover')
            .provideHover(
                document,
                new fakeVscode.module.Position(0, 0),
                NO_CANCEL,
            );

    const mount = (count: number) =>
        Array.from({ length: count }, (_, n) =>
            fakeVscode.openDocument(example(n), `lead: $sine(${n})\n`),
        );

    test("an example's opening is held back", async () => {
        const sent: string[] = [];
        await docsDocumentsMiddleware().sendNotification(
            'textDocument/didOpen',
            async (type) => {
                sent.push(type as string);
            },
            { textDocument: { uri: example(0) } },
        );
        expect(sent).toEqual([]);
    });

    test("an example's diagnostics are never asked of the server", async () => {
        const next = vi.fn();
        const answer = await docsDocumentsMiddleware().sendRequest(
            'textDocument/diagnostic',
            { textDocument: { uri: example(0) } },
            NO_CANCEL as never,
            next,
        );
        expect(answer).toBeNull();
        expect(next).not.toHaveBeenCalled();
    });

    /** What the server heard of examples, up to a hover of the second. */
    const heardBeforeHover = async (documents: vscode.TextDocument[]) => {
        await hover(documents[1]);
        return server.received.filter(({ uri }) => uri);
    };
    const HOVERED = [
        { method: 'textDocument/didOpen', uri: example(1) },
        { method: 'textDocument/hover', uri: example(1) },
    ];

    test('mounting sends nothing of an example not asked about', async () => {
        start();
        await running();
        expect(await heardBeforeHover(mount(2))).toEqual(HOVERED);
    });

    test('examples mounted before the server starts are not part of its start', async () => {
        const documents = mount(2);
        start();
        await running();
        expect(await heardBeforeHover(documents)).toEqual(HOVERED);
    });

    test('a hover opens the example, once', async () => {
        start();
        await running();
        const [document] = mount(3);
        await hover(document);
        await hover(document);
        expect(server.received.filter(({ uri }) => uri)).toEqual([
            { method: 'textDocument/didOpen', uri: example(0) },
            { method: 'textDocument/hover', uri: example(0) },
            { method: 'textDocument/hover', uri: example(0) },
        ]);
    });

    test('the server holds the 16 asked about last', async () => {
        start();
        await running();
        const documents = mount(17);
        for (const document of documents.slice(0, 16)) {
            await hover(document);
        }
        await hover(documents[0]);
        await hover(documents[16]);
        expect(server.urisOf('textDocument/didClose')).toEqual([example(1)]);
    });

    describe('once the server holds 16', () => {
        const DID_OPEN = 'textDocument/didOpen';
        const DID_CLOSE = 'textDocument/didClose';

        /** The next example, with the server full and `received` emptied. */
        const fill = async () => {
            start();
            await running();
            const documents = mount(17);
            for (const document of documents.slice(0, 16)) {
                await hover(document);
            }
            server.received.length = 0;
            return documents[16];
        };

        test('requests for the next follow its opening', async () => {
            const document = await fill();
            await Promise.all([
                hover(document),
                fakeVscode
                    .provider('Definition')
                    .provideDefinition(
                        document,
                        new fakeVscode.module.Position(0, 0),
                        NO_CANCEL,
                    ),
            ]);
            const [closed, opened, ...requests] = server.methods();
            expect([closed, opened]).toEqual([DID_CLOSE, DID_OPEN]);
            expect(requests.sort()).toEqual([
                'textDocument/definition',
                'textDocument/hover',
            ]);
        });

        test('unmounting the next as it opens leaves it closed', async () => {
            const document = await fill();
            const hovered = hover(document);
            fakeVscode.closeDocument(document);
            await hovered;
            await settled();
            expect(
                server.received
                    .filter(({ uri }) => uri === example(16))
                    .map(({ method }) => method)
                    .filter((method) => method !== 'textDocument/hover'),
            ).toEqual([DID_OPEN, DID_CLOSE]);
        });
    });

    test('unmounting one the server holds closes it there', async () => {
        start();
        await running();
        const [seen, unseen] = mount(2);
        await hover(seen);
        fakeVscode.closeDocument(unseen);
        fakeVscode.closeDocument(seen);
        await vi.waitFor(() =>
            expect(server.urisOf('textDocument/didClose')).toEqual([
                example(0),
            ]),
        );
    });

    test('answer nothing but hover and go to definition', async () => {
        start();
        await running();
        await initialized();
        const [document] = mount(1);
        server.received.length = 0;
        const actions = await fakeVscode
            .provider('CodeActions')
            .provideCodeActions(
                document,
                new fakeVscode.module.Range(0, 0, 0, 0),
                { diagnostics: [], triggerKind: 1 },
                NO_CANCEL,
            );
        expect(actions).toEqual([]);
        expect(server.received).toEqual([]);
    });
});
