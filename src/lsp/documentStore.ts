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
    dialectForPath,
    LineIndex,
    buildScopes,
    diffEdit,
    lowerShoreline,
    offsetAfter,
    parseShoreline,
    projectOriginalPosition,
    takesExpectedType,
    toPatchSpan,
    validateShorelineAst,
    type LoweredResult,
    type ParseResult,
    type PatchDialect,
    type ScopeIndex,
    type SourceEdit,
    type ValidationResult,
} from '@shoreline/lang';
import {
    expectedTypesOf,
    NO_KEYED_TYPES,
    keptTypes,
    sameKeyedTypes,
    untypedBindings,
    type KeyedTypes,
} from './expectedTypes';
import type { ReadExpectedTypes } from './expectedTypeReader';
import { offsetRangeFromLspRange, rangeFromOffsets } from './lspHelpers';
import type { SessionDirectory } from './sessionDir';
import type { TscBridge } from './tscBridge';

/** Versions of one document that positions can be followed from. */
const EDIT_LOG_LIMIT = 1000;

/** Checks of one text to settle its `:=` names' expected types. */
const MAX_TYPE_PASSES = 3;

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
    /** The expected types `lowered` gives `:=` names. */
    expected: KeyedTypes;
    /** Expected types that `lowered` leaves out, as they would mean others. */
    refused: KeyedTypes;
    readonly scopes: ScopeIndex;
}

/** Reads what the code around each `:=` of `doc` expects of it. */
export type ExpectedTypeReader = (
    doc: OpenDocumentState,
    signal: AbortSignal,
) => Promise<ReadExpectedTypes | null>;

/**
 * What `text` reads as. One the parser fails on, such as text nested too
 * deeply for it, reads as no code and one error.
 */
function readPatch(
    text: string,
    expected: KeyedTypes,
    dialect: PatchDialect,
): {
    parsed: ParseResult;
    lowered: LoweredResult;
} {
    try {
        const parsed = parseShoreline(text, { dialect, recover: true });
        const validation = validateShorelineAst(parsed);
        return {
            lowered: lowerShoreline(
                parsed,
                'check',
                validation,
                expectedTypesOf(validation, expected),
            ),
            parsed,
        };
    } catch (err) {
        console.error('[shoreline-lsp] A patch could not be read:', err);
        const parsed: ParseResult = {
            ...parseShoreline('', { cache: false, dialect }),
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
 * The client's open patches, which the type checker has open too. Maps
 * positions between each patch and the code the checker reads.
 */
export class DocumentStore {
    private readonly docs = new Map<string, OpenDocumentState>();
    private readonly editLogs = new Map<string, LoggedChange[]>();
    private readonly settling = new Map<
        string,
        { done: Promise<void>; stop: AbortController }
    >();
    /** How expected types are read. They settle only while tsc is ready. */
    readExpectedTypes: ExpectedTypeReader | null = null;

    constructor(
        private readonly sessionDir: SessionDirectory,
        private readonly bridge: TscBridge,
    ) {}

    get(uri: string): OpenDocumentState | undefined {
        return this.docs.get(uri);
    }

    private virtualUriOf(uri: string, dialect: PatchDialect): string {
        return this.sessionDir.virtualUri(
            createHash('sha1').update(uri).digest('hex').slice(0, 16),
            dialect,
        );
    }

    private buildState(
        uri: string,
        version: number,
        text: string,
        prev?: OpenDocumentState,
        {
            refused = prev?.refused ?? NO_KEYED_TYPES,
            types: expected = prev?.expected ?? NO_KEYED_TYPES,
        }: Partial<ReadExpectedTypes> = {},
    ): OpenDocumentState {
        const dialect = dialectForPath(uri);
        const { lowered, parsed } = readPatch(text, expected, dialect);
        return {
            expected,
            refused,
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
            virtualUri: this.virtualUriOf(uri, dialect),
            virtualVersion: (prev?.virtualVersion ?? 0) + 1,
        };
    }

    private sync(doc: OpenDocumentState): void {
        this.bridge.syncOverlay(
            doc.virtualUri,
            doc.virtualVersion,
            doc.lowered.code,
        );
        this.settle(doc);
    }

    /**
     * Resolves once the open text of `uri` has its `:=` names' expected types,
     * or once they cannot be read.
     */
    async settled(uri: string): Promise<void> {
        await this.settling.get(uri)?.done;
    }

    /**
     * Reads the expected types of every open text again. Resolves once they
     * settle, to whether any text's lowered code changed.
     */
    async settleAll(): Promise<boolean> {
        const before = [...this.docs.values()];
        for (const doc of before) {
            this.settle(doc);
        }
        await Promise.all(before.map(({ uri }) => this.settled(uri)));
        return before.some((doc) => this.docs.get(doc.uri) !== doc);
    }

    /**
     * Gives `doc`'s `:=` names the types that the code around them expects,
     * as another version of its lowered code, until they no longer change.
     */
    private settle(doc: OpenDocumentState): void {
        this.settling.get(doc.uri)?.stop.abort();
        this.settling.delete(doc.uri);
        const readTypes = this.readExpectedTypes;
        if (
            !readTypes ||
            !this.bridge.isReady ||
            ![...untypedBindings(doc.validation).values()].some(({ node }) =>
                takesExpectedType(node),
            )
        ) {
            return;
        }
        const stop = new AbortController();
        const run = async () => {
            let current = doc;
            for (let pass = 0; pass < MAX_TYPE_PASSES; pass++) {
                const read = await readTypes(current, stop.signal).catch(
                    () => null,
                );
                // A type is kept only once a read has checked it.
                const types =
                    read && pass === MAX_TYPE_PASSES - 1
                        ? { ...read, types: keptTypes(read) }
                        : read;
                if (
                    !types ||
                    stop.signal.aborted ||
                    this.docs.get(current.uri) !== current ||
                    sameKeyedTypes(types.types, current.expected)
                ) {
                    return;
                }
                current = this.buildState(
                    current.uri,
                    current.version,
                    current.text,
                    current,
                    types,
                );
                this.docs.set(current.uri, current);
                this.bridge.syncOverlay(
                    current.virtualUri,
                    current.virtualVersion,
                    current.lowered.code,
                );
                if (types.isSettled) {
                    return;
                }
            }
        };
        const done = run().finally(() => {
            if (this.settling.get(doc.uri)?.stop === stop) {
                this.settling.delete(doc.uri);
            }
        });
        this.settling.set(doc.uri, { done, stop });
    }

    onDidOpen(params: DidOpenTextDocumentParams): void {
        const { uri, version, text } = params.textDocument;
        const doc = this.buildState(uri, version, text);
        this.docs.set(uri, doc);
        this.editLogs.set(uri, []);
        this.sync(doc);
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
        this.sync(next);
    }

    onDidClose(params: DidCloseTextDocumentParams): void {
        const { uri } = params.textDocument;
        const doc = this.docs.get(uri);
        if (!doc) {
            return;
        }
        this.docs.delete(uri);
        this.editLogs.delete(uri);
        this.settling.get(uri)?.stop.abort();
        this.settling.delete(uri);
        this.bridge.closeOverlay(doc.virtualUri);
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
