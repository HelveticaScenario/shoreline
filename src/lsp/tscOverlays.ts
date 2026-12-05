interface Overlay {
    version: number;
    text: string;
}

/**
 * `code` as tsc keeps it, with every character in the same place: tsc refuses
 * half of a surrogate pair, and drops a byte order mark at the start.
 */
export function tscText(code: string): string {
    return code.toWellFormed().replace(/^\uFEFF/, ' ');
}

type Notify = (method: string, params: unknown) => void;

/** The in-memory files tsc should have open, and which ones it was told of. */
export class TscOverlays {
    private readonly wanted = new Map<string, Overlay>();
    private readonly sent = new Map<string, Overlay>();

    set(uri: string, version: number, text: string): void {
        this.wanted.set(uri, { text: tscText(text), version });
    }

    delete(uri: string): void {
        this.wanted.delete(uri);
    }

    /** Forgets what was sent: the next tsc process starts with no files. */
    reset(): void {
        this.sent.clear();
    }

    /** Sends every file this tsc process was not told of. */
    sendAll(notify: Notify): void {
        for (const uri of this.wanted.keys()) {
            this.send(uri, notify);
        }
    }

    /** Tells tsc what changed about `uri` since it was last told. */
    send(uri: string, notify: Notify): void {
        const wanted = this.wanted.get(uri);
        const sent = this.sent.get(uri);
        if (wanted === sent) {
            return;
        }
        if (!wanted) {
            this.sent.delete(uri);
            notify('textDocument/didClose', { textDocument: { uri } });
            return;
        }
        this.sent.set(uri, wanted);
        const { text, version } = wanted;
        if (sent) {
            notify('textDocument/didChange', {
                contentChanges: [{ text }],
                textDocument: { uri, version },
            });
        } else {
            notify('textDocument/didOpen', {
                textDocument: { languageId: 'typescript', text, uri, version },
            });
        }
    }
}
