import { fileURLToPath } from 'node:url';
import { LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import {
    SpanMapKind,
    type SourceFile,
    type SpanMapFeature,
} from 'typescript-7/ast';
import {
    TypeFlags,
    type API,
    type Checker,
    type Program,
    type Snapshot,
} from 'typescript-7/async';
import {
    projectOriginalPosition,
    toPatchSpan,
    type SourceSpan,
} from '@shoreline/lang';
import type { DocumentStore, OpenDocumentState } from './documentStore';
import { untilAborted } from './responseError';
import type { TscBridge } from './tscBridge';
import { tscText } from './tscOverlays';

/** The types of text, numbers, booleans and nothing. */
export const PLAIN_TYPE_FLAGS =
    TypeFlags.StringLike |
    TypeFlags.NumberLike |
    TypeFlags.BooleanLike |
    TypeFlags.VoidLike |
    TypeFlags.Null;

export const HINT_TIMEOUT_MS = 1500;
export const REFACTOR_TIMEOUT_MS = 3000;

/**
 * The checker's view of one patch's current text. Calls made together, without
 * awaiting in between, travel to tsc as one batch.
 */
export interface CheckerContext {
    api: API<true>;
    snapshot: Snapshot;
    program: Program;
    checker: Checker;
    sourceFile: SourceFile;
    toVirtual(offset: number, feature: SpanMapFeature): number | null;
    toVirtualEnd(offset: number, feature: SpanMapFeature): number | null;
    toOriginal(
        virtual: SourceSpan,
    ): { span: SourceSpan; exact: boolean } | null;
}

export interface CheckerAccess {
    /**
     * Runs `fn` on a fresh snapshot of `doc`, disposed when it settles.
     * Rejects with a `ResponseError`: ContentModified when the text moved on,
     * RequestCancelled when `signal` aborts, and ServerCancelled when the
     * type checker is not ready or `timeoutMs` passes. An error `fn` itself
     * throws passes through.
     */
    withChecker<T>(
        doc: OpenDocumentState,
        opts: { signal: AbortSignal; timeoutMs: number },
        fn: (context: CheckerContext) => Promise<T>,
    ): Promise<T>;
}

function contentModified(): ResponseError {
    return new ResponseError(
        LSPErrorCodes.ContentModified,
        'The patch has changed',
    );
}

async function runOnSnapshot<T>(
    bridge: TscBridge,
    docs: DocumentStore,
    doc: OpenDocumentState,
    stop: AbortSignal,
    fn: (context: CheckerContext) => Promise<T>,
): Promise<T> {
    const { lowered, virtualUri } = doc;
    if (docs.get(doc.uri) !== doc) {
        throw contentModified();
    }
    const api = await bridge.getSyncedApi(virtualUri, stop);
    if (!api) {
        throw new ResponseError(
            LSPErrorCodes.ServerCancelled,
            'The type checker is not ready',
        );
    }

    let snapshot: Snapshot | undefined;
    // Calls on a disposed snapshot fail, so disposing it also ends whatever
    // `fn` has left to do.
    const dispose = () => void snapshot?.dispose().catch(() => {});
    stop.addEventListener('abort', dispose, { once: true });
    try {
        snapshot = await api.getCurrentLanguageServerSnapshot();
        stop.throwIfAborted();
        const file = fileURLToPath(virtualUri);
        const project = await snapshot.getDefaultProjectForFile(file);
        const sourceFile = await project?.program.getSourceFile(file);
        stop.throwIfAborted();
        if (!project || sourceFile?.text !== tscText(lowered.code)) {
            throw contentModified();
        }
        return await fn({
            api,
            checker: project.checker,
            program: project.program,
            snapshot,
            sourceFile,
            toOriginal: (virtual) => toPatchSpan(lowered.spanMap, virtual),
            toVirtual: (offset, feature) =>
                projectOriginalPosition(lowered.spanMap, offset, feature),
            toVirtualEnd: (offset, feature) => {
                if (
                    projectOriginalPosition(
                        lowered.spanMap,
                        offset,
                        feature,
                    ) === null
                ) {
                    return null;
                }
                const atom = lowered.segments.find(
                    (s) =>
                        s.kind === SpanMapKind.Atom &&
                        s.originalStart <= offset &&
                        offset < s.originalEnd &&
                        ((s.features as number) & (feature as number)) ===
                            (feature as number),
                );
                return atom ? atom.virtualEnd : null;
            },
        });
    } catch (err) {
        if (err instanceof ResponseError || bridge.isCurrentApi(api)) {
            throw err;
        }
        throw contentModified();
    } finally {
        stop.removeEventListener('abort', dispose);
        dispose();
    }
}

/** The checker access of one tsc session. */
export function createCheckerAccess(
    bridge: TscBridge,
    docs: DocumentStore,
): CheckerAccess {
    return {
        withChecker(doc, { signal, timeoutMs }, fn) {
            const stop = AbortSignal.any([
                signal,
                AbortSignal.timeout(timeoutMs),
            ]);
            return untilAborted(
                runOnSnapshot(bridge, docs, doc, stop, fn),
                stop,
            );
        },
    };
}
