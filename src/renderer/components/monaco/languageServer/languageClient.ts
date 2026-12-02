/**
 * Thin Monaco LSP 3.17 client talking directly to `shoreline-lsp` over an
 * Electron `MessagePort`. Registers the three editor commands (`openDocs`,
 * `renameAtPosition`, `placeCursor`) and the `shoreline-docs-page:` opener.
 */
import type { IDisposable, IPosition, editor } from 'monaco-editor';
import { MonacoLanguageClient } from 'monaco-languageclient';
import * as vscode from 'vscode';
import {
    BrowserMessageReader,
    BrowserMessageWriter,
    CloseAction,
    DefinitionRequest,
    ErrorAction,
    type Middleware,
} from 'vscode-languageclient/browser';
import {
    LANGUAGE_SERVER_PORT_MESSAGE,
    type PrettierConfig,
} from '../../../../shared/ipcTypes';
import {
    parseDocsPageUri,
    type DocsTarget,
} from '../../../../shared/dsl/docsIndex';
import { toLspPrettierSettings } from '../../../../shared/dsl/prettierOptions';
import type {
    RunOutputHintRecord,
    ShorelineLspSettings,
    WorkspaceAssetEntry,
} from '../../../../lsp/protocol';
import electronAPI from '../../../electronAPI';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { executeCommand } from '../../../keybindings/commands';
import { SHOW_DOCS_COMMAND } from '../../docsCommand';
import { definitionTarget } from './definitionTarget';
import { PATCH_LANGUAGE } from '../patchLanguage';

const OPEN_DOCS_COMMAND = 'shoreline.openDocs';
const RENAME_AT_POSITION_COMMAND = 'shoreline.renameAtPosition';
const PLACE_CURSOR_COMMAND = 'shoreline.placeCursor';

const TRUSTED_DOCS_LINKS = { enabledCommands: [OPEN_DOCS_COMMAND] };

function trustMarkdown(value: unknown): void {
    if (value instanceof vscode.MarkdownString) {
        value.isTrusted = TRUSTED_DOCS_LINKS;
    }
}

function connectPort(): Promise<MessagePort> {
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
        const onMessage = (event: MessageEvent) => {
            if (
                event.data?.type !== LANGUAGE_SERVER_PORT_MESSAGE ||
                event.data.id !== id
            ) {
                return;
            }
            window.removeEventListener('message', onMessage);
            resolve(event.ports[0]);
        };
        window.addEventListener('message', onMessage);
        electronAPI.languageServer.connect(id);
    });
}

function editorForUri(
    monaco: Monaco,
    uri: string,
): editor.ICodeEditor | undefined {
    return monaco.editor
        .getEditors()
        .find((e) => e.getModel()?.uri.toString() === uri);
}

function registerShorelineCommands(monaco: Monaco): IDisposable[] {
    return [
        monaco.editor.registerCommand(
            OPEN_DOCS_COMMAND,
            (_accessor, target: DocsTarget | undefined) => {
                if (target?.name && target?.symbolType) {
                    executeCommand(SHOW_DOCS_COMMAND, target);
                }
            },
        ),
        monaco.editor.registerCommand(
            RENAME_AT_POSITION_COMMAND,
            (_accessor, uri: string, line: number, character: number) => {
                const ed = editorForUri(monaco, uri);
                if (!ed) {
                    return;
                }
                ed.setPosition({ column: character + 1, lineNumber: line + 1 });
                ed.focus();
                ed.trigger('shoreline-lsp', 'editor.action.rename', {});
            },
        ),
        monaco.editor.registerCommand(
            PLACE_CURSOR_COMMAND,
            (_accessor, uri: string, line: number, character: number) => {
                const ed = editorForUri(monaco, uri);
                if (!ed) {
                    return;
                }
                ed.setPosition({ column: character + 1, lineNumber: line + 1 });
                ed.focus();
            },
        ),
        monaco.editor.registerEditorOpener({
            openCodeEditor(_source, resource) {
                const target = parseDocsPageUri(resource.toString());
                if (!target) {
                    return false;
                }
                executeCommand(SHOW_DOCS_COMMAND, target);
                return true;
            },
        }),
    ];
}

function createMiddleware(): Middleware {
    return {
        async provideCompletionItem(document, position, context, token, next) {
            const result = await next(document, position, context, token);
            const items = Array.isArray(result) ? result : result?.items;
            if (items) {
                for (const item of items) {
                    trustMarkdown(item.documentation);
                }
            }
            return result;
        },
        async resolveCompletionItem(item, token, next) {
            const resolved = await next(item, token);
            if (resolved) {
                trustMarkdown(resolved.documentation);
            }
            return resolved;
        },
        async provideHover(document, position, token, next) {
            const hover = await next(document, position, token);
            if (hover) {
                for (const content of hover.contents) {
                    trustMarkdown(content);
                }
            }
            return hover;
        },
        async provideSignatureHelp(document, position, context, token, next) {
            const help = await next(document, position, context, token);
            if (help) {
                for (const sig of help.signatures) {
                    trustMarkdown(sig.documentation);
                    for (const param of sig.parameters) {
                        trustMarkdown(param.documentation);
                    }
                }
            }
            return help;
        },
    };
}

interface ActiveClient {
    client: MonacoLanguageClient;
    monaco: Monaco;
}

let activeClient: ActiveClient | null = null;
let pendingSettings: ShorelineLspSettings | null = null;
let pendingAssets: readonly WorkspaceAssetEntry[] | null = null;
let pendingMidi: readonly string[] | null = null;
let previousStopped: Promise<void> = Promise.resolve();

function flushPendingState(client: MonacoLanguageClient): void {
    const payload: Record<string, unknown> = {};
    if (pendingSettings) payload.settings = pendingSettings;
    if (pendingAssets) payload.assets = pendingAssets;
    if (pendingMidi) payload.midiDevices = pendingMidi;
    if (Object.keys(payload).length > 0) {
        void client.sendNotification('shoreline/configure', payload);
    }
}

export function pushSettingsToLsp(config: PrettierConfig): void {
    pendingSettings = toLspPrettierSettings(config);
    if (activeClient) {
        void activeClient.client.sendNotification('shoreline/configure', {
            settings: pendingSettings,
        });
    }
}

export function pushAssetsToLsp(assets: readonly WorkspaceAssetEntry[]): void {
    pendingAssets = assets;
    if (activeClient) {
        void activeClient.client.sendNotification('shoreline/configure', {
            assets,
        });
    }
}

export function pushMidiDevicesToLsp(devices: readonly string[]): void {
    pendingMidi = devices;
    if (activeClient) {
        void activeClient.client.sendNotification('shoreline/configure', {
            midiDevices: devices,
        });
    }
}

export function pushRunResultsToLsp(
    uri: string,
    records: readonly RunOutputHintRecord[],
): void {
    if (activeClient) {
        void activeClient.client.sendNotification('shoreline/runResults', {
            records,
            uri,
        });
    }
}

export interface LspDefinitionResult {
    docs: boolean;
    definition: {
        model: editor.ITextModel;
        start: number;
        end: number;
    } | null;
}

/** Resolves `textDocument/definition` via `shoreline-lsp` for Cmd/Ctrl+click. */
export async function definitionAtViaLsp(
    model: editor.ITextModel,
    position: IPosition,
): Promise<LspDefinitionResult> {
    if (!activeClient) {
        return { definition: null, docs: false };
    }
    const { client, monaco } = activeClient;
    const raw = await client.sendRequest(DefinitionRequest.type, {
        position: {
            character: position.column - 1,
            line: position.lineNumber - 1,
        },
        textDocument: { uri: model.uri.toString() },
    });
    const target = definitionTarget(raw);
    if (!target) {
        return { definition: null, docs: false };
    }
    if (parseDocsPageUri(target.uri) !== null) {
        return { definition: null, docs: true };
    }
    const found = monaco.editor.getModel(monaco.Uri.parse(target.uri));
    if (!found) {
        return { definition: null, docs: false };
    }
    const offsetOf = (p: { line: number; character: number }) =>
        found.getOffsetAt({ column: p.character + 1, lineNumber: p.line + 1 });
    return {
        definition: {
            end: offsetOf(target.range.end),
            model: found,
            start: offsetOf(target.range.start),
        },
        docs: false,
    };
}

export function startLanguageClient(monaco: Monaco): IDisposable {
    let disposed = false;
    let client: MonacoLanguageClient | undefined;
    let port: MessagePort | undefined;
    const registrations = registerShorelineCommands(monaco);

    const startOnce = async () => {
        if (disposed) {
            return;
        }
        const nextPort = await connectPort();
        if (disposed) {
            nextPort.close();
            return;
        }
        port = nextPort;
        client = new MonacoLanguageClient({
            clientOptions: {
                documentSelector: [{ language: PATCH_LANGUAGE }],
                errorHandler: {
                    closed: () => ({ action: CloseAction.DoNotRestart }),
                    error: () => ({ action: ErrorAction.Continue }),
                },
                middleware: createMiddleware(),
            },
            messageTransports: {
                reader: new BrowserMessageReader(nextPort),
                writer: new BrowserMessageWriter(nextPort),
            },
            name: 'Shoreline Language Server',
        });
        await client.start();
        if (disposed) {
            return;
        }
        activeClient = { client, monaco };
        flushPendingState(client);
    };

    const starting = previousStopped.then(startOnce);

    // Reconnect automatically if the supervisor restarts `shoreline-lsp`.
    const onSupervisorPort = (event: MessageEvent) => {
        if (
            disposed ||
            event.data?.type !== LANGUAGE_SERVER_PORT_MESSAGE ||
            event.data.id !== 'reconnect'
        ) {
            return;
        }
        const newPort = event.ports[0];
        if (!newPort) {
            return;
        }
        const oldClient = client;
        const oldPort = port;
        port = newPort;
        void (async () => {
            if (activeClient?.client === oldClient) {
                activeClient = null;
            }
            await oldClient?.dispose().catch(() => {});
            oldPort?.close();
            if (disposed) {
                newPort.close();
                return;
            }
            const nextClient = new MonacoLanguageClient({
                clientOptions: {
                    documentSelector: [{ language: PATCH_LANGUAGE }],
                    errorHandler: {
                        closed: () => ({ action: CloseAction.DoNotRestart }),
                        error: () => ({ action: ErrorAction.Continue }),
                    },
                    middleware: createMiddleware(),
                },
                messageTransports: {
                    reader: new BrowserMessageReader(newPort),
                    writer: new BrowserMessageWriter(newPort),
                },
                name: 'Shoreline Language Server',
            });
            client = nextClient;
            await nextClient.start();
            if (!disposed) {
                activeClient = { client: nextClient, monaco };
                flushPendingState(nextClient);
            }
        })();
    };
    window.addEventListener('message', onSupervisorPort);

    const stop = async () => {
        await starting.catch(() => {});
        if (activeClient?.client === client) {
            activeClient = null;
        }
        await client?.dispose().catch(() => {});
        port?.close();
    };

    return {
        dispose() {
            disposed = true;
            window.removeEventListener('message', onSupervisorPort);
            for (const registration of registrations) {
                registration.dispose();
            }
            previousStopped = stop();
        },
    };
}
