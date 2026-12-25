/** A language server on the far end of the ports the client is handed. */
import { LANGUAGE_SERVER_PORT_MESSAGE } from '../../../../../shared/ipcTypes';

/** The page the client runs on. */
const page = new EventTarget();
Object.assign(globalThis, { window: page });

/** Main's side of the page's connect request. */
export const main: { connect(id: string): void } = { connect() {} };

/** What stands in for `electronAPI`. */
export const fakeElectronAPI = {
    default: {
        languageServer: { connect: (id: string) => main.connect(id) },
    },
};

interface Message {
    id?: number | string;
    method?: string;
    params?: { textDocument?: { uri?: string } };
}

type Answer = (params: never) => unknown;

/** A refusal, as a server words it. */
export class Refusal {
    constructor(
        readonly message: string,
        readonly code = -32803,
    ) {}
}

/** The answer to a request about text that has changed since. */
export const CONTENT_MODIFIED = new Refusal('content modified', -32801);

/** A request the server always answers and leaves out of `received`: once its
 *  answer is back, so is everything the client sent before it. */
export const MARKER = 'test/marker';

const CAPABILITIES = {
    codeActionProvider: true,
    completionProvider: {},
    definitionProvider: true,
    diagnosticProvider: {
        identifier: 'shoreline',
        interFileDependencies: true,
        workspaceDiagnostics: false,
    },
    hoverProvider: true,
    renameProvider: { prepareProvider: true },
    textDocumentSync: { change: 2, openClose: true },
};

export class FakeLanguageServer {
    /** Everything the client sent, in order, over every port. */
    readonly received: { method: string; uri?: string }[] = [];
    /** The answer to each method; null for the rest. */
    readonly answers = new Map<string, Answer>([
        ['initialize', () => ({ capabilities: CAPABILITIES })],
    ]);
    /** Leaves every request waiting. */
    silent = false;
    private port: MessagePort | null = null;
    /** The server's ends of the ports neither side has closed. */
    private readonly open = new Set<MessagePort>();

    /** Hands the client a new port, as Main does. Returns the server's end. */
    handPort(id: string): MessagePort {
        const { port1, port2 } = new MessageChannel();
        this.port = port2;
        this.open.add(port2);
        port2.addEventListener('close', () => this.open.delete(port2));
        port2.onmessage = ({ data }) => void this.receive(port2, data);
        page.dispatchEvent(
            Object.assign(new Event('message'), {
                data: { id, type: LANGUAGE_SERVER_PORT_MESSAGE },
                ports: [port1],
            }),
        );
        return port2;
    }

    /** Whether neither side has closed `port`. */
    isOpen(port: MessagePort): boolean {
        return this.open.has(port);
    }

    crash(): void {
        this.port?.close();
    }

    /** Closes every port, including those no client took. */
    closeAll(): void {
        for (const port of this.open) {
            port.close();
        }
    }

    methods(): string[] {
        return this.received.map(({ method }) => method);
    }

    urisOf(method: string): (string | undefined)[] {
        return this.received
            .filter((message) => message.method === method)
            .map(({ uri }) => uri);
    }

    private async receive(
        port: MessagePort,
        { id, method, params }: Message,
    ): Promise<void> {
        if (!method) {
            return;
        }
        if (method === MARKER) {
            port.postMessage({ id, jsonrpc: '2.0', result: null });
            return;
        }
        this.received.push({ method, uri: params?.textDocument?.uri });
        if (id === undefined || this.silent) {
            return;
        }
        const result = await this.answers.get(method)?.(params as never);
        port.postMessage(
            result instanceof Refusal
                ? {
                      error: { code: result.code, message: result.message },
                      id,
                      jsonrpc: '2.0',
                  }
                : { id, jsonrpc: '2.0', result: result ?? null },
        );
    }
}
