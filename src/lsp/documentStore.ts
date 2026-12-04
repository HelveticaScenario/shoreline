import { createHash } from 'node:crypto';
import type {
    DidChangeTextDocumentParams,
    DidCloseTextDocumentParams,
    DidOpenTextDocumentParams,
    Position,
    Range,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import {
    applyEdit,
    diagnostic,
    LineIndex,
    buildScopes,
    diffEdit,
    lowerShoreline,
    offsetAfter,
    parseShoreline,
    projectOriginalPosition,
    toPatchSpan,
    type LoweredResult,
    type ParseResult,
    type ScopeIndex,
    type SourceEdit,
    type ValidationResult,
} from '@shoreline/lang';
import { isDocsExample } from '../shared/languageTooling';
import { offsetRangeFromLspRange, rangeFromOffsets } from './lspHelpers';
import type { SessionDirectory } from './sessionDir';
import type { TscBridge } from './tscBridge';

/** Docs examples open in the type checker at once. */
const DOCS_EXAMPLE_LIMIT = 16;
/** Versions of one document that positions can be followed from. */
const EDIT_LOG_LIMIT = 1000;

export interface OpenDocumentState {
    uri: string;
    virtualUri: string;
    /** Stays the same until the document closes; another opening has another. */
    opening: symbol;
    version: number;
    virtualVersion: number;
    text: string;
    lines: LineIndex;
    /** Lines of the lowered code the checker reads. */
    virtualLines: LineIndex;
    parsed: ParseResult;
    lowered: LoweredResult;
    validation: ValidationResult;
    readonly scopes: ScopeIndex;
    isDocsExample: boolean;
}

/**
 * What `text` reads as. One the parser fails on, such as text nested too
 * deeply for it, reads as no code and one error.
 */
function readPatch(text: string): {
    parsed: ParseResult;
    lowered: LoweredResult;
} {
    try {
        const parsed = parseShoreline(text, { recover: true });
        return { lowered: lowerShoreline(parsed, 'check'), parsed };
    } catch (err) {
        console.error('[shoreline-lsp] A patch could not be read:', err);
        const parsed: ParseResult = {
            ...parseShoreline('', { cache: false }),
            diagnostics: [
                diagnostic(
                    'SYNTAX',
                    { end: text.length, start: 0 },
                    'This patch could not be read. It may be nested too deeply.',
                ),
            ],
            recovered: true,
        };
        return { lowered: lowerShoreline(parsed, 'check'), parsed };
    }
}

/** The edits that made the version after `version`, in order. */
interface LoggedChange {
    version: number;
    edits: readonly SourceEdit[];
}

function applyContentChanges(
    text: string,
    changes: DidChangeTextDocumentParams['contentChanges'],
): { text: string; edits: SourceEdit[] } {
    const edits: SourceEdit[] = [];
    let current = text;
    for (const change of changes) {
        const edit =
            'range' in change && change.range
                ? {
                      ...offsetRangeFromLspRange(
                          new LineIndex(current),
                          change.range,
                      ),
                      text: change.text,
                  }
                : diffEdit(current, change.text);
        if (edit) {
            edits.push(edit);
            current = applyEdit(current, edit);
        }
    }
    return { edits, text: current };
}

/**
 * The client's open patches, which the type checker always has open, and docs
 * examples, which it opens when one is asked about. Maps positions between
 * each document and the code the checker reads.
 */
export class DocumentStore {
    private readonly docs = new Map<string, OpenDocumentState>();
    private readonly editLogs = new Map<string, LoggedChange[]>();
    /** Docs examples open in the type checker, least recently used first. */
    private readonly openExamples = new Set<string>();
    /** How many running requests hold each document. */
    private readonly holds = new Map<string, number>();

    constructor(
        private readonly sessionDir: SessionDirectory,
        private readonly bridge: TscBridge,
    ) {}

    get(uri: string): OpenDocumentState | undefined {
        return this.docs.get(uri);
    }

    private virtualUriOf(uri: string): string {
        return this.sessionDir.virtualUri(
            createHash('sha1').update(uri).digest('hex').slice(0, 16),
            isDocsExample(uri) ? 'docs' : 'patches',
        );
    }

    private buildState(
        uri: string,
        version: number,
        text: string,
        prev?: OpenDocumentState,
    ): OpenDocumentState {
        const { lowered, parsed } = readPatch(text);
        return {
            isDocsExample: isDocsExample(uri),
            lines: new LineIndex(text),
            lowered,
            opening: prev?.opening ?? Symbol(uri),
            parsed,
            get scopes() {
                return buildScopes(parsed.program);
            },
            text,
            uri,
            validation: lowered.validation,
            version,
            virtualLines: new LineIndex(lowered.code),
            virtualUri: this.virtualUriOf(uri),
            virtualVersion: (prev?.virtualVersion ?? 0) + 1,
        };
    }

    private sync(doc: OpenDocumentState): void {
        this.bridge.syncOverlay(
            doc.virtualUri,
            doc.virtualVersion,
            doc.lowered.code,
        );
    }

    /** Opens a docs example in the type checker, if it is not open there. */
    ensureSynced(doc: OpenDocumentState): void {
        if (!doc.isDocsExample) {
            return;
        }
        const isOpen = this.openExamples.delete(doc.uri);
        this.openExamples.add(doc.uri);
        this.closeSpareExamples();
        if (!isOpen) {
            this.sync(doc);
        }
    }

    /** Keeps `uri` open in the type checker until the returned call. */
    hold(uri: string): () => void {
        this.holds.set(uri, (this.holds.get(uri) ?? 0) + 1);
        return () => {
            const left = this.holds.get(uri)! - 1;
            if (left > 0) {
                this.holds.set(uri, left);
                return;
            }
            this.holds.delete(uri);
            this.closeSpareExamples();
        };
    }

    private closeSpareExamples(): void {
        for (const uri of this.openExamples) {
            if (this.openExamples.size <= DOCS_EXAMPLE_LIMIT) {
                return;
            }
            if (!this.holds.has(uri)) {
                this.openExamples.delete(uri);
                this.bridge.closeOverlay(this.virtualUriOf(uri));
            }
        }
    }

    onDidOpen(params: DidOpenTextDocumentParams): void {
        const { uri, version, text } = params.textDocument;
        const doc = this.buildState(uri, version, text);
        this.docs.set(uri, doc);
        this.editLogs.set(uri, []);
        if (!doc.isDocsExample) {
            this.sync(doc);
        }
    }

    onDidChange(params: DidChangeTextDocumentParams): void {
        const { uri, version } = params.textDocument;
        const prev = this.docs.get(uri);
        if (!prev) {
            return;
        }
        const { edits, text } = applyContentChanges(
            prev.text,
            params.contentChanges,
        );
        const next = this.buildState(uri, version, text, prev);
        this.docs.set(uri, next);
        const log = this.editLogs.get(uri)!;
        log.push({ edits, version: prev.version });
        if (log.length > EDIT_LOG_LIMIT) {
            log.shift();
        }
        if (!next.isDocsExample || this.openExamples.has(uri)) {
            this.sync(next);
        }
    }

    onDidClose(params: DidCloseTextDocumentParams): void {
        const { uri } = params.textDocument;
        const doc = this.docs.get(uri);
        if (!doc) {
            return;
        }
        this.docs.delete(uri);
        this.editLogs.delete(uri);
        if (this.openExamples.delete(uri) || !doc.isDocsExample) {
            this.bridge.closeOverlay(doc.virtualUri);
        }
    }

    closeAll(): void {
        for (const uri of [...this.docs.keys()]) {
            this.onDidClose({ textDocument: { uri } });
        }
    }

    /** Whether positions in `version` of a document can be followed to now. */
    canFollow(uri: string, version: number): boolean {
        return this.changesSince(uri, version) !== null;
    }

    /**
     * Where `offset` in `version` of a document is in its current text, or
     * null when that version is too old to follow or the text there changed.
     */
    mapOffsetSince(
        uri: string,
        version: number,
        offset: number,
    ): number | null {
        const changes = this.changesSince(uri, version);
        return changes
            ? changes
                  .flatMap(({ edits }) => edits)
                  .reduce<number | null>(
                      (at, edit) =>
                          at === null ? null : offsetAfter([edit], at),
                      offset,
                  )
            : null;
    }

    private changesSince(
        uri: string,
        version: number,
    ): readonly LoggedChange[] | null {
        if (this.docs.get(uri)?.version === version) {
            return [];
        }
        const log = this.editLogs.get(uri) ?? [];
        const first = log.findIndex((change) => change.version === version);
        return first < 0 ? null : log.slice(first);
    }
}

/**
 * Where `position` is in the lowered code, or null where `feature` reads
 * nothing. With `snapPrefix`, a track's prefix stands for its name.
 */
export function toVirtualPosition(
    { lines, lowered, validation, virtualLines }: OpenDocumentState,
    position: Position,
    feature: SpanMapFeature,
    snapPrefix = false,
): Position | null {
    let offset = lines.offsetAt(position.line, position.character);
    if (snapPrefix) {
        const track = validation.validTracks.find(
            ({ name, prefix }) => prefix.start <= offset && offset < name.start,
        );
        offset = track?.name.start ?? offset;
    }
    const virtual = projectOriginalPosition(lowered.spanMap, offset, feature);
    return virtual === null ? null : virtualLines.positionAt(virtual);
}

/**
 * Where a range of the lowered code is in the patch, or null when it is not
 * all in one copied piece of text that takes part in `feature`.
 */
export function toPatchRange(
    { lines, lowered, virtualLines }: OpenDocumentState,
    virtual: Range,
    feature: SpanMapFeature,
): Range | null {
    const place = toPatchSpan(
        lowered.spanMap,
        offsetRangeFromLspRange(virtualLines, virtual),
        feature,
    );
    return place?.exact ? rangeFromOffsets(lines, place.span) : null;
}
