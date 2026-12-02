import type {
    PrepareRenameParams,
    Range,
    RenameParams,
    TextEdit,
    WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import {
    LineIndex,
    findInnermostNodeAt,
    projectOriginalPosition,
    trackNameError,
} from '@shoreline/lang';
import type { DocumentStore } from './documentStore';
import type { OpenDocumentState } from './lspHelpers';
import { isGlobalNameTaken } from './trackSemantics';
import type { TscBridge } from './tscBridge';

export interface RenameDeps {
    docs: DocumentStore;
    bridge: TscBridge;
    libPath: string;
}

function classifyRenameOffset(
    doc: OpenDocumentState,
    offset: number,
): { isTrack: boolean; adjustedOffset: number; forbidden: boolean } {
    for (const track of doc.lowered.validation.validTracks) {
        if (offset >= track.label.start && offset <= track.label.end) {
            if (offset <= track.name.end) {
                return {
                    adjustedOffset: Math.max(offset, track.name.start),
                    forbidden: false,
                    isTrack: true,
                };
            }
            if (
                track.suffix?.kind === 'group' &&
                offset >= track.suffix.start &&
                offset <= track.suffix.end
            ) {
                return {
                    adjustedOffset: offset,
                    forbidden: false,
                    isTrack: true,
                };
            }
            return { adjustedOffset: offset, forbidden: true, isTrack: false };
        }
    }
    const hit = findInnermostNodeAt(doc.parsed.program, offset);
    if (
        hit &&
        hit.node.type === 'Identifier' &&
        typeof hit.node.name === 'string' &&
        doc.lowered.validation.validTrackByName.has(hit.node.name)
    ) {
        return { adjustedOffset: offset, forbidden: false, isTrack: true };
    }
    return { adjustedOffset: offset, forbidden: false, isTrack: false };
}

export async function handlePrepareRename(
    deps: RenameDeps,
    params: PrepareRenameParams,
    signal: AbortSignal,
): Promise<{ range: Range; placeholder: string } | null> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return null;
    }
    await deps.docs.ensureSynced(doc);

    const rawOffset = doc.lines.offsetAt(
        params.position.line,
        params.position.character,
    );
    const info = classifyRenameOffset(doc, rawOffset);
    if (info.forbidden) {
        return null;
    }

    const vOffset = projectOriginalPosition(
        doc.lowered.spanMap,
        info.adjustedOffset,
        SpanMapFeature.Rename,
    );
    if (vOffset === null) {
        return null;
    }
    const vPos = new LineIndex(doc.lowered.code).positionAt(vOffset);

    const raw = await deps.bridge.request<
        { range: Range; placeholder: string } | Range | null
    >(
        'textDocument/prepareRename',
        { position: vPos, textDocument: { uri: doc.virtualUri } },
        signal,
    );
    if (!raw) {
        return null;
    }

    const vRange = 'range' in raw ? raw.range : raw;
    const mappedRange = deps.docs.mapVirtualRangeToOriginal(doc, vRange, true);
    if (!mappedRange) {
        return null;
    }

    const placeholder =
        'placeholder' in raw
            ? raw.placeholder
            : doc.text.slice(
                  doc.lines.offsetAt(
                      mappedRange.start.line,
                      mappedRange.start.character,
                  ),
                  doc.lines.offsetAt(
                      mappedRange.end.line,
                      mappedRange.end.character,
                  ),
              );
    return { placeholder, range: mappedRange };
}

function requestFailed(message: string): Error {
    const err = new Error(message) as Error & { code?: number };
    err.code = -32803;
    return err;
}

export async function handleRename(
    deps: RenameDeps,
    params: RenameParams,
    signal: AbortSignal,
): Promise<WorkspaceEdit | null> {
    const doc = deps.docs.get(params.textDocument.uri);
    if (!doc) {
        return null;
    }
    await deps.docs.ensureSynced(doc);

    const rawOffset = doc.lines.offsetAt(
        params.position.line,
        params.position.character,
    );
    const info = classifyRenameOffset(doc, rawOffset);
    if (info.forbidden) {
        throw requestFailed('Cannot rename a channel suffix');
    }

    if (info.isTrack) {
        const nameErr = trackNameError(params.newName);
        if (nameErr) {
            throw requestFailed(nameErr);
        }
        if (doc.lowered.validation.validTrackByName.has(params.newName)) {
            throw requestFailed(
                `There is already a track named ${params.newName}`,
            );
        }
        const taken = await isGlobalNameTaken(
            params.newName,
            deps.bridge,
            deps.libPath,
        );
        if (taken) {
            throw requestFailed(
                `${params.newName} is already taken by a global and cannot name a track`,
            );
        }
    }

    const vOffset = projectOriginalPosition(
        doc.lowered.spanMap,
        info.adjustedOffset,
        SpanMapFeature.Rename,
    );
    if (vOffset === null) {
        return null;
    }
    const vPos = new LineIndex(doc.lowered.code).positionAt(vOffset);

    const rawEdit = await deps.bridge.request<WorkspaceEdit | null>(
        'textDocument/rename',
        {
            newName: params.newName,
            position: vPos,
            textDocument: { uri: doc.virtualUri },
        },
        signal,
    );
    if (!rawEdit) {
        return null;
    }

    const rawEdits: TextEdit[] = [];
    if (rawEdit.changes?.[doc.virtualUri]) {
        rawEdits.push(...rawEdit.changes[doc.virtualUri]);
    }
    for (const change of rawEdit.documentChanges ?? []) {
        if (
            'textDocument' in change &&
            change.textDocument.uri === doc.virtualUri
        ) {
            rawEdits.push(...(change.edits as TextEdit[]));
        }
    }

    const seen = new Set<string>();
    const mappedEdits: TextEdit[] = [];
    for (const edit of rawEdits) {
        const origRange = deps.docs.mapVirtualRangeToOriginal(
            doc,
            edit.range,
            true,
        );
        if (!origRange) {
            continue;
        }
        const key = `${origRange.start.line}:${origRange.start.character}:${origRange.end.line}:${origRange.end.character}`;
        if (!seen.has(key)) {
            seen.add(key);
            mappedEdits.push({ newText: edit.newText, range: origRange });
        }
    }

    if (mappedEdits.length === 0) {
        return null;
    }

    return {
        documentChanges: [
            {
                edits: mappedEdits,
                textDocument: { uri: doc.uri, version: doc.version },
            },
        ],
    };
}
