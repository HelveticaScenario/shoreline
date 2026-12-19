/**
 * The editor's LSP client. It speaks to `shoreline-lsp` over a `MessagePort`
 * Main hands over, and moves to the new port whenever Main restarts the
 * server.
 */
import type { IDisposable, IPosition, editor } from 'monaco-editor';
import { MonacoLanguageClient } from 'monaco-languageclient';
import * as vscode from 'vscode';
import {
    CloseAction,
    ErrorAction,
    type LocationLink,
    State,
} from 'vscode-languageclient';
import { parseDocsPageUri } from '../../../../shared/dsl/docsIndex';
import { LANGUAGE_SERVER_PORT_MESSAGE } from '../../../../shared/ipcTypes';
import electronAPI from '../../../electronAPI';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { PATCH_LANGUAGE } from '../patchLanguage';
import { SONG_LANGUAGE } from '../../../song/songLanguage';
import { registerCodeActionCommand } from './codeActionGuard';
import { toLspPosition, toMonacoPosition } from '../positions';
import { registerLanguageCommands } from './languageCommands';
import { createMiddleware } from './middleware';
import { openPortTransport, type PortTransport } from './portTransport';

const CLIENT_NAME = 'Shoreline Language Server';

/** The id of a port Main sends unasked, to a server it restarted. */
const RECONNECT_ID = 'reconnect';

let outputChannel: vscode.LogOutputChannel | null = null;

/** The base client stops itself when its port closes while it initializes,
 *  and rejects with nobody listening because it is not running yet. */
class PortClient extends MonacoLanguageClient {
    override stop(timeout?: number): Promise<void> {
        return this.isRunning() ? super.stop(timeout) : Promise.resolve();
    }
}

function createClient(
    monaco: Monaco,
    { transports }: PortTransport,
): MonacoLanguageClient {
    outputChannel ??= vscode.window.createOutputChannel(CLIENT_NAME, {
        log: true,
    });
    const client = new PortClient({
        clientOptions: {
            documentSelector: [
                { language: PATCH_LANGUAGE },
                { language: SONG_LANGUAGE },
            ],
            errorHandler: {
                // A start the close cuts short fails first: the client forgets
                // the start once it has closed, and nobody would hear of it.
                closed: async () => {
                    await client.start().catch(() => {});
                    return { action: CloseAction.DoNotRestart, handled: true };
                },
                error: () => ({ action: ErrorAction.Continue, handled: true }),
            },
            middleware: createMiddleware(monaco),
            outputChannel,
        },
        messageTransports: transports,
        name: CLIENT_NAME,
    });
    return client;
}

interface ActiveClient {
    client: MonacoLanguageClient;
    monaco: Monaco;
}

let activeClient: ActiveClient | null = null;

/**
 * Runs a client over `port`. Returns a function that closes the port and
 * settles once nothing of the client is registered.
 */
function openConnection(
    monaco: Monaco,
    port: MessagePort,
): () => Promise<void> {
    const transport = openPortTransport(port);
    const client = createClient(monaco, transport);
    const stopped = new Promise<void>((resolve) => {
        client.onDidChangeState(({ newState }) => {
            if (newState === State.Running) {
                activeClient = { client, monaco };
            } else if (newState !== State.Starting) {
                if (activeClient?.client === client) {
                    activeClient = null;
                }
                resolve();
            }
        });
    });
    client.start().catch((error: unknown) => {
        console.warn('The language client did not start:', error);
    });
    return () => {
        transport.close();
        return stopped;
    };
}

/** The connected client, or null while none is. */
export function activeLanguageClient(): MonacoLanguageClient | null {
    return activeClient?.client ?? null;
}

export interface LspDefinitionResult {
    docs: boolean;
    definition: {
        model: editor.ITextModel;
        start: number;
        end: number;
    } | null;
}

/** Where the name at `position` is declared, for Cmd/Ctrl+click. */
export async function definitionAtViaLsp(
    model: editor.ITextModel,
    position: IPosition,
): Promise<LspDefinitionResult> {
    if (!activeClient) {
        return { definition: null, docs: false };
    }
    const { client, monaco } = activeClient;
    const links = await client.sendRequest<LocationLink[] | null>(
        'textDocument/definition',
        {
            position: toLspPosition(position),
            textDocument: { uri: model.uri.toString() },
        },
    );
    const link = links?.[0];
    if (!link) {
        return { definition: null, docs: false };
    }
    if (parseDocsPageUri(link.targetUri) !== null) {
        return { definition: null, docs: true };
    }
    const found = monaco.editor.getModel(monaco.Uri.parse(link.targetUri));
    if (!found) {
        return { definition: null, docs: false };
    }
    return {
        definition: {
            end: found.getOffsetAt(
                toMonacoPosition(link.targetSelectionRange.end),
            ),
            model: found,
            start: found.getOffsetAt(
                toMonacoPosition(link.targetSelectionRange.start),
            ),
        },
        docs: false,
    };
}

/**
 * The previous client's shutdown. A client connects only once the one before
 * it has let go of the editor.
 */
let previousStopped: Promise<void> = Promise.resolve();

export function startLanguageClient(monaco: Monaco): IDisposable {
    const id = crypto.randomUUID();
    let disposed = false;
    let close: (() => Promise<void>) | null = null;
    const registrations = [
        ...registerLanguageCommands(monaco),
        registerCodeActionCommand(monaco),
    ];

    /** Every close and open of this client's connections, one at a time. */
    let turn = previousStopped;

    const closeConnection = async () => {
        const closing = close;
        close = null;
        await closing?.();
    };

    const onPort = (event: MessageEvent) => {
        const port = event.ports[0];
        if (
            event.data?.type !== LANGUAGE_SERVER_PORT_MESSAGE ||
            (event.data.id !== id && event.data.id !== RECONNECT_ID) ||
            !port
        ) {
            return;
        }
        turn = turn.then(closeConnection).then(() => {
            if (disposed) {
                port.close();
            } else {
                close = openConnection(monaco, port);
            }
        });
    };

    void turn.then(() => {
        if (!disposed) {
            window.addEventListener('message', onPort);
            electronAPI.languageServer.connect(id);
        }
    });

    return {
        dispose() {
            disposed = true;
            window.removeEventListener('message', onPort);
            for (const registration of registrations) {
                registration.dispose();
            }
            previousStopped = turn.then(closeConnection);
        },
    };
}
