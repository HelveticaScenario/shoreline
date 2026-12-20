import {
    LSPErrorCodes,
    ResponseError,
    type Diagnostic,
    type DocumentDiagnosticReport,
    type Location,
    type LocationLink,
    type Position,
} from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import { docsPageUri } from '../../shared/dsl/docsIndex';
import { songDeclarationAt } from '../../shared/song/songDeclarations';
import { FILE_START } from '../lspHelpers';
import { SONG_DECLARATIONS } from '../sessionDir';
import type { SessionDirPaths } from '../sessionDir';
import { songCompletions } from './songCompletions';
import { songScriptDiagnostics } from './songDiagnostics';
import {
    isSongUri,
    type SongDocument,
    type SongDocuments,
} from './songDocuments';

/** What a request about a song script reads. */
interface SongRequestContext {
    songs: SongDocuments;
    signal: AbortSignal;
}

const SONG_DTS_LINES = new LineIndex(SONG_DECLARATIONS.text);

/** Requests tsc answers about a song script as about any TypeScript file. */
const PASSED_THROUGH = new Set([
    'textDocument/completion',
    'textDocument/documentHighlight',
    'textDocument/hover',
    'textDocument/signatureHelp',
]);

type Targets = Location | (Location | LocationLink)[] | null;

const asLink = (item: Location | LocationLink): LocationLink =>
    'targetUri' in item
        ? item
        : {
              targetRange: item.range,
              targetSelectionRange: item.range,
              targetUri: item.uri,
          };

/**
 * Where tsc's definitions are: in the script itself, or on the Docs page of
 * a song API name. A target anywhere else has nowhere to show.
 */
function songLinks(
    doc: SongDocument,
    paths: SessionDirPaths,
    found: Targets,
): LocationLink[] {
    const items = Array.isArray(found) ? found : found ? [found] : [];
    return items.flatMap((item): LocationLink[] => {
        const link = asLink(item);
        if (link.targetUri === doc.virtualUri) {
            return [{ ...link, targetUri: doc.uri }];
        }
        if (link.targetUri !== paths.songLibUri) {
            return [];
        }
        const { character, line } = link.targetSelectionRange.start;
        const name = songDeclarationAt(
            SONG_DECLARATIONS,
            SONG_DTS_LINES.offsetAt(line, character),
        );
        return name === null
            ? []
            : [
                  {
                      originSelectionRange: link.originSelectionRange,
                      targetRange: FILE_START,
                      targetSelectionRange: FILE_START,
                      targetUri: docsPageUri({ name, symbolType: 'song' }),
                  },
              ];
    });
}

/** tsc's answer to `method` about `doc`, at `params`' position if any. */
function askTsc<T>(
    { songs, signal }: SongRequestContext,
    doc: SongDocument,
    method: string,
    params: object,
): Promise<T | null> {
    return songs.bridge.request<T | null>(
        method,
        { ...params, textDocument: { uri: doc.virtualUri } },
        signal,
    );
}

async function answer(
    ctx: SongRequestContext,
    doc: SongDocument,
    method: string,
    params: object,
): Promise<unknown> {
    if (method === 'textDocument/diagnostic') {
        const tsc = await askTsc<{ items?: Diagnostic[] }>(
            ctx,
            doc,
            method,
            {},
        );
        const report: DocumentDiagnosticReport = {
            items: [
                ...songScriptDiagnostics(
                    doc.text,
                    ctx.songs.contextOf(doc.uri),
                ),
                ...(tsc?.items ?? []).map(
                    ({ relatedInformation: _, ...item }) => item,
                ),
            ],
            kind: 'full',
        };
        return report;
    }
    if (method === 'textDocument/completion') {
        const { position } = params as { position: Position };
        const own = songCompletions(
            doc,
            ctx.songs.contextOf(doc.uri),
            ctx.songs.midiInputs,
            doc.lines.offsetAt(position.line, position.character),
        );
        if (own) {
            return own;
        }
    }
    if (method === 'textDocument/definition') {
        const found = await askTsc<Targets>(ctx, doc, method, params);
        return songLinks(doc, ctx.songs.paths, found);
    }
    return PASSED_THROUGH.has(method) ? askTsc(ctx, doc, method, params) : null;
}

/**
 * The answer to a request about a song script, or undefined for a request
 * about anything else. Positions in a song script are tsc's own; an answer
 * about text that changed while it was asked rejects with ContentModified.
 */
export function handleSongRequest(
    songs: SongDocuments,
    method: string,
    params: unknown,
    signal: AbortSignal,
): Promise<unknown> | undefined {
    const ctx = { signal, songs };
    const uri = (params as { textDocument?: { uri?: unknown } } | null)
        ?.textDocument?.uri;
    if (typeof uri !== 'string' || !isSongUri(uri)) {
        return undefined;
    }
    const doc = songs.get(uri);
    if (!doc) {
        return Promise.resolve(null);
    }
    return answer(ctx, doc, method, params as object).then((result) => {
        if (songs.get(uri) !== doc) {
            throw new ResponseError(
                LSPErrorCodes.ContentModified,
                `${uri} changed`,
            );
        }
        return result;
    });
}
