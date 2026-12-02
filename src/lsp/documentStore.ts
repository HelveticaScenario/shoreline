import { createHash } from 'node:crypto';
import type {
    DidChangeTextDocumentParams,
    DidCloseTextDocumentParams,
    DidOpenTextDocumentParams,
    Position,
    Range,
} from 'vscode-languageserver-protocol';
import { SpanMap, SpanMapFeature } from 'typescript-7/ast';
import {
    LineIndex,
    lowerShoreline,
    parseShoreline,
    projectOriginalPosition,
} from '@shoreline/lang';
import { rangeFromOffsets, type OpenDocumentState } from './lspHelpers';
import type { SessionDirectory } from './sessionDir';
import type { TscBridge } from './tscBridge';

const DOCS_LRU_CAP = 16;

function shortHash(input: string): string {
    return createHash('sha1').update(input).digest('hex').slice(0, 16);
}

export function isDocsExampleUri(uri: string): boolean {
    return (
        uri.includes('/shoreline-docs/') ||
        uri.includes('shoreline-docs-example') ||
        uri.includes('docsExample=1')
    );
}

function applyContentChanges(
    text: string,
    changes: DidChangeTextDocumentParams['contentChanges'],
): string {
    let current = text;
    for (const change of changes) {
        if ('range' in change && change.range) {
            const lines = new LineIndex(current);
            const start = lines.offsetAt(
                change.range.start.line,
                change.range.start.character,
            );
            const end = lines.offsetAt(
                change.range.end.line,
                change.range.end.character,
            );
            current =
                current.slice(0, start) + change.text + current.slice(end);
        } else {
            current = change.text;
        }
    }
    return current;
}

/**
 * Manages open patch buffers and lazily-synced docs example overlays (LRU 16),
 * plus bidirectional `SpanMap` position/range projection helpers.
 */
export class DocumentStore {
    private readonly docs = new Map<string, OpenDocumentState>();
    private readonly docsLru: string[] = [];
    private readonly openedVirtual = new Set<string>();

    constructor(
        private readonly sessionDir: SessionDirectory,
        private readonly bridge: TscBridge,
    ) {}

    get(uri: string): OpenDocumentState | undefined {
        return this.docs.get(uri);
    }

    private buildState(
        uri: string,
        version: number,
        text: string,
        prevVirtualVersion: number,
    ): OpenDocumentState {
        const isDocs = isDocsExampleUri(uri);
        const id = shortHash(uri);
        const virtualUri = isDocs
            ? this.sessionDir.virtualDocUri(id)
            : this.sessionDir.virtualPatchUri(id);
        const parsed = parseShoreline(text, { recover: true });
        const lowered = lowerShoreline(parsed, 'check');
        return {
            isDocsExample: isDocs,
            lines: new LineIndex(text),
            lowered,
            parsed,
            text,
            uri,
            version,
            virtualUri,
            virtualVersion: prevVirtualVersion + 1,
        };
    }

    async ensureSynced(doc: OpenDocumentState): Promise<void> {
        if (!doc.isDocsExample) {
            if (!this.openedVirtual.has(doc.virtualUri)) {
                this.openedVirtual.add(doc.virtualUri);
                await this.bridge.syncOverlay(
                    doc.virtualUri,
                    doc.virtualVersion,
                    doc.lowered.code,
                );
            }
            return;
        }
        const idx = this.docsLru.indexOf(doc.virtualUri);
        if (idx >= 0) {
            this.docsLru.splice(idx, 1);
        }
        this.docsLru.push(doc.virtualUri);

        if (!this.openedVirtual.has(doc.virtualUri)) {
            this.openedVirtual.add(doc.virtualUri);
            await this.bridge.syncOverlay(
                doc.virtualUri,
                doc.virtualVersion,
                doc.lowered.code,
            );
        }

        while (this.docsLru.length > DOCS_LRU_CAP) {
            const evicted = this.docsLru.shift()!;
            if (this.openedVirtual.delete(evicted)) {
                await this.bridge.closeOverlay(evicted);
            }
        }
    }

    async onDidOpen(params: DidOpenTextDocumentParams): Promise<void> {
        const { uri, version, text } = params.textDocument;
        const doc = this.buildState(uri, version, text, 0);
        this.docs.set(uri, doc);
        if (!doc.isDocsExample) {
            this.openedVirtual.add(doc.virtualUri);
            await this.bridge.syncOverlay(
                doc.virtualUri,
                doc.virtualVersion,
                doc.lowered.code,
            );
        }
    }

    async onDidChange(params: DidChangeTextDocumentParams): Promise<void> {
        const { uri, version } = params.textDocument;
        const prev = this.docs.get(uri);
        if (!prev) {
            return;
        }
        const nextText = applyContentChanges(prev.text, params.contentChanges);
        const next = this.buildState(
            uri,
            version,
            nextText,
            prev.virtualVersion,
        );
        this.docs.set(uri, next);
        if (!next.isDocsExample || this.openedVirtual.has(next.virtualUri)) {
            this.openedVirtual.add(next.virtualUri);
            await this.bridge.syncOverlay(
                next.virtualUri,
                next.virtualVersion,
                next.lowered.code,
            );
        }
    }

    async onDidClose(params: DidCloseTextDocumentParams): Promise<void> {
        const { uri } = params.textDocument;
        const doc = this.docs.get(uri);
        if (!doc) {
            return;
        }
        this.docs.delete(uri);
        const lruIdx = this.docsLru.indexOf(doc.virtualUri);
        if (lruIdx >= 0) {
            this.docsLru.splice(lruIdx, 1);
        }
        if (this.openedVirtual.delete(doc.virtualUri)) {
            await this.bridge.closeOverlay(doc.virtualUri);
        }
    }

    snapTrackPrefixOffset(doc: OpenDocumentState, offset: number): number {
        for (const track of doc.lowered.validation.validTracks) {
            if (offset >= track.prefix.start && offset < track.name.start) {
                return track.name.start;
            }
        }
        return offset;
    }

    projectToVirtualPosition(
        doc: OpenDocumentState,
        position: Position,
        feature: SpanMapFeature,
        snapPrefix = false,
    ): Position | null {
        let offset = doc.lines.offsetAt(position.line, position.character);
        if (snapPrefix) {
            offset = this.snapTrackPrefixOffset(doc, offset);
        }
        const vOffset = projectOriginalPosition(
            doc.lowered.spanMap,
            offset,
            feature,
        );
        if (vOffset === null) {
            return null;
        }
        return new LineIndex(doc.lowered.code).positionAt(vOffset);
    }

    mapVirtualRangeToOriginal(
        doc: OpenDocumentState,
        vRange: Range,
        requireExact = false,
    ): Range | null {
        const vLines = new LineIndex(doc.lowered.code);
        const vStart = vLines.offsetAt(
            vRange.start.line,
            vRange.start.character,
        );
        const vEnd = vLines.offsetAt(vRange.end.line, vRange.end.character);
        const mapped = doc.lowered.spanMap.virtualToOriginalSpan({
            end: vEnd,
            pos: vStart,
        });
        if (
            requireExact
                ? !SpanMap.isExact(mapped.fidelity)
                : SpanMap.isNone(mapped.fidelity)
        ) {
            return null;
        }
        return rangeFromOffsets(doc.lines, mapped.range.pos, mapped.range.end);
    }
}
