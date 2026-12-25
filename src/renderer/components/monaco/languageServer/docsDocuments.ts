import type { Middleware } from 'vscode-languageclient';
import { isDocsExample } from '../../../../shared/languageTooling';

/** Docs examples the server holds at once. */
const MAX_OPEN = 16;

const DID_OPEN = 'textDocument/didOpen';
const DID_CLOSE = 'textDocument/didClose';

/** The requests a docs example answers. */
const DOCS_REQUESTS = new Set([
    'textDocument/hover',
    'textDocument/definition',
]);

const methodOf = (type: string | { method: string }): string =>
    typeof type === 'string' ? type : type.method;

function docsUriOf(params: unknown): string | null {
    const uri = (params as { textDocument?: { uri?: unknown } } | null)
        ?.textDocument?.uri;
    return typeof uri === 'string' && isDocsExample(uri) ? uri : null;
}

/**
 * Keeps docs examples off the server until one is hovered or asked for a
 * definition, and answers nothing else for them. The server holds the
 * {@link MAX_OPEN} examples asked about last. Serves one connection.
 */
export function docsDocumentsMiddleware(): Required<
    Pick<Middleware, 'sendNotification' | 'sendRequest'>
> {
    /** Opens and closes each mounted example on the server. */
    const mounted = new Map<
        string,
        { open(): Promise<void>; close(): Promise<void> }
    >();
    /** The examples the server holds, least recently asked about first. */
    const onServer = new Set<string>();

    /** Sends everything before it returns, so that what a caller sends next,
     *  about this example or another, follows it. */
    const ensureOpen = (uri: string): Promise<unknown> | undefined => {
        const example = mounted.get(uri);
        if (!example) {
            return;
        }
        const known = onServer.delete(uri);
        onServer.add(uri);
        if (known) {
            return;
        }
        const sent = [...onServer].slice(0, -MAX_OPEN).map((oldest) => {
            onServer.delete(oldest);
            return mounted.get(oldest)?.close();
        });
        return Promise.all([...sent, example.open()]);
    };

    return {
        async sendNotification(type, next, params) {
            const uri = docsUriOf(params);
            if (uri === null) {
                return next(type, params);
            }
            const method = methodOf(type);
            if (method === DID_OPEN) {
                mounted.set(uri, {
                    close: () =>
                        next(DID_CLOSE, {
                            textDocument: { uri },
                        } as typeof params),
                    open: () => next(type, params),
                });
            } else if (method === DID_CLOSE) {
                mounted.delete(uri);
                if (onServer.delete(uri)) {
                    return next(type, params);
                }
            }
        },
        async sendRequest(type, param, token, next) {
            const uri = docsUriOf(param);
            if (uri === null) {
                return next(type, param, token);
            }
            if (!DOCS_REQUESTS.has(methodOf(type))) {
                // Every feature of the client reads null as no answer.
                return null as Awaited<ReturnType<typeof next>>;
            }
            await ensureOpen(uri);
            return next(type, param, token);
        },
    };
}
