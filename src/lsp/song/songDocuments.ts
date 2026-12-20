import { createHash } from 'node:crypto';
import type {
    DidChangeTextDocumentParams,
    DidCloseTextDocumentParams,
    DidOpenTextDocumentParams,
} from 'vscode-languageserver-protocol';
import { applyEdit, LineIndex } from '@shoreline/lang';
import { isSongPath } from '../../shared/song/songPaths';
import { offsetRangeFromLspRange } from '../lspHelpers';
import type { SongContext } from '../protocol';
import type { SessionDirectory, SessionDirPaths } from '../sessionDir';
import type { TscBridge } from '../tscBridge';

/** Whether `uri` names a song script, which is plain TypeScript and no patch. */
export const isSongUri = isSongPath;

/**
 * The file a URI names, whichever way its path is escaped: Main and the
 * editor escape a path's characters differently.
 */
function fileKey(uri: string): string {
    try {
        return decodeURIComponent(new URL(uri).pathname);
    } catch {
        return uri;
    }
}

/** An open song script: tsc has its text as is, so positions in it are tsc's. */
export interface SongDocument {
    uri: string;
    /** The file tsc has open for it, in the songs project. */
    virtualUri: string;
    version: number;
    text: string;
    lines: LineIndex;
}

function changed(
    text: string,
    changes: DidChangeTextDocumentParams['contentChanges'],
): string {
    let current = text;
    for (const change of changes) {
        current =
            'range' in change && change.range
                ? applyEdit(current, {
                      ...offsetRangeFromLspRange(
                          new LineIndex(current),
                          change.range,
                      ),
                      text: change.text,
                  })
                : change.text;
    }
    return current;
}

/**
 * The open song scripts. Each is an overlay of the songs project, which
 * declares the song API alone, so a song script never sees the patch DSL.
 */
export class SongDocuments {
    private readonly docs = new Map<string, SongDocument>();
    /** What each song script's cues can name, by `fileKey`, open or not. */
    private readonly contexts = new Map<string, SongContext>();
    readonly paths: SessionDirPaths;

    /** The app's MIDI inputs, which a `midi` function's `device` names. */
    midiInputs: readonly string[] = [];

    constructor(
        private readonly sessionDir: SessionDirectory,
        readonly bridge: TscBridge,
    ) {
        this.paths = sessionDir.paths;
    }

    get(uri: string): SongDocument | undefined {
        return this.docs.get(uri);
    }

    setContext(context: SongContext): void {
        this.contexts.set(fileKey(context.songUri), context);
    }

    /** What the cues of the song script at `uri` can name; undefined until Main tells. */
    contextOf(uri: string): SongContext | undefined {
        return this.contexts.get(fileKey(uri));
    }

    /** Takes a notification about a song script; false for any other document. */
    handleNotification(method: string, params: unknown): boolean {
        const uri = (params as { textDocument?: { uri?: unknown } } | null)
            ?.textDocument?.uri;
        if (typeof uri !== 'string' || !isSongUri(uri)) {
            return false;
        }
        switch (method) {
            case 'textDocument/didOpen': {
                const { text, version } = (params as DidOpenTextDocumentParams)
                    .textDocument;
                this.set(uri, version, text);
                return true;
            }
            case 'textDocument/didChange': {
                const p = params as DidChangeTextDocumentParams;
                const doc = this.docs.get(uri);
                if (doc) {
                    this.set(
                        uri,
                        p.textDocument.version,
                        changed(doc.text, p.contentChanges),
                    );
                }
                return true;
            }
            case 'textDocument/didClose': {
                this.close((params as DidCloseTextDocumentParams).textDocument);
                return true;
            }
        }
        return false;
    }

    closeAll(): void {
        for (const uri of [...this.docs.keys()]) {
            this.close({ uri });
        }
    }

    private set(uri: string, version: number, text: string): void {
        const virtualUri =
            this.docs.get(uri)?.virtualUri ??
            this.sessionDir.songUri(
                createHash('sha1').update(uri).digest('hex').slice(0, 16),
            );
        const doc = {
            lines: new LineIndex(text),
            text,
            uri,
            version,
            virtualUri,
        };
        this.docs.set(uri, doc);
        this.bridge.syncOverlay(virtualUri, version, text);
    }

    private close({ uri }: { uri: string }): void {
        const doc = this.docs.get(uri);
        if (doc) {
            this.docs.delete(uri);
            this.bridge.closeOverlay(doc.virtualUri);
        }
    }
}
