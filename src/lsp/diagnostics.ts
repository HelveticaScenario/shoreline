import {
    DiagnosticSeverity,
    LSPErrorCodes,
    type Diagnostic,
} from 'vscode-languageserver-protocol';
import {
    buildRunTable,
    diagnostic,
    type ShorelineDiagnostic,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { rangeFromOffsets, rangeKey } from './lspHelpers';
import { hasCode, isNotReady } from './responseError';
import type { RequestContext } from './serverServices';
import { libPathFor } from './sessionDir';
import { checkTracks, type TrackChecks } from './trackSemantics';
import { TscDiagnosticReader } from './tscDiagnostics';
import { askTsc } from './tscQuery';

/** Longer than any check takes: an edit cancels it, so nothing waits for it. */
const CHECK_TIMEOUT_MS = 10_000;

/** More than the times tsc may stop before it is paused. */
const MAX_TRIES = 10;

const NO_TRACKS: TrackChecks = {
    diagnostics: [],
    kinds: new Map(),
    voidValueBindings: new Set(),
};

interface TypeChecks {
    tsc: readonly Diagnostic[];
    tracks: TrackChecks;
    /** Part of the check failed, with nothing else to show that it did. */
    failed: boolean;
}

/** Whether asking again may work: what tsc was asked about changed or ended. */
function wasInterrupted(err: unknown): boolean {
    return hasCode(
        err,
        LSPErrorCodes.ContentModified,
        LSPErrorCodes.RequestCancelled,
    );
}

/**
 * Checks the types of `doc`. A check that tsc stops during starts over when
 * tsc is back, so that its errors stay until new ones replace them.
 */
async function checkTypes(
    ctx: RequestContext,
    doc: OpenDocumentState,
): Promise<TypeChecks> {
    const { services, signal } = ctx;
    for (let tries = 1; ; tries++) {
        const needsChecker =
            doc.validation.validTracks.length > 0 ||
            doc.validation.validValueBindings.length > 0;
        const [tsc, tracks] = await Promise.allSettled([
            askTsc<{ items?: Diagnostic[] }>(ctx, doc, 'diagnostic'),
            !needsChecker
                ? NO_TRACKS
                : services.checker.withChecker(
                      doc,
                      { signal, timeoutMs: CHECK_TIMEOUT_MS },
                      (context) =>
                          checkTracks(
                              context,
                              doc,
                              libPathFor(services.paths, doc.parsed.dialect),
                          ),
                  ),
        ]);
        const errors = [tsc, tracks].flatMap((part) =>
            part.status === 'rejected' ? [part.reason as unknown] : [],
        );
        const interrupted = errors.find(wasInterrupted);
        // Nothing shows the check of a text that changed or closed, so its
        // failure is not logged: tsc fails on a text it has already closed.
        const isGone = signal.aborted || services.docs.get(doc.uri) !== doc;
        if (errors.length > 0 && isGone) {
            throw interrupted ?? errors[0];
        }
        if (interrupted && tries < MAX_TRIES) {
            continue;
        }
        // The editor shows by itself that tsc is down.
        const isDown = tsc.status === 'rejected' && isNotReady(tsc.reason);
        const failed = errors.length > 0 && !isDown;
        if (failed) {
            console.error('[shoreline-lsp] Type checking failed:', ...errors);
        }
        return {
            failed,
            tracks: tracks.status === 'fulfilled' ? tracks.value : NO_TRACKS,
            tsc: (tsc.status === 'fulfilled' && tsc.value?.items) || [],
        };
    }
}

/**
 * What `read` gives, or null if it fails, which is logged: code nested almost
 * too deeply for the parser is too deep for whatever walks it.
 */
function readOrNull<T>(what: string, read: () => T): T | null {
    try {
        return read();
    } catch (err) {
        console.error(`[shoreline-lsp] Reading ${what} failed:`, err);
        return null;
    }
}

/** The patch's own `errors`, as the editor takes them. */
function toDiagnostics(
    doc: OpenDocumentState,
    errors: readonly ShorelineDiagnostic[],
    severity: DiagnosticSeverity = DiagnosticSeverity.Error,
): Diagnostic[] {
    return errors.map((error) => ({
        code: error.code,
        message: error.message,
        range: rangeFromOffsets(doc.lines, error),
        severity,
        source: 'shoreline',
    }));
}

const FAILED_CHECK = diagnostic(
    'FAILED_CHECK',
    { end: 0, start: 0 },
    'Part of this patch could not be checked, so some of its errors may not show.',
);

/** `diagnostics` without any that say the same of the same text twice. */
function withoutRepeats(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    const seen = new Set<string>();
    return diagnostics.filter(({ message, range }) => {
        const key = rangeKey(range) + JSON.stringify(message);
        return !seen.has(key) && seen.add(key);
    });
}

export async function handleDiagnostic(
    ctx: RequestContext,
    params: { textDocument: { uri: string } },
): Promise<{ kind: 'full'; items: Diagnostic[] }> {
    const { services } = ctx;
    const doc = services.docs.get(params.textDocument.uri);
    if (!doc) {
        return { items: [], kind: 'full' };
    }
    const { failed, tracks, tsc } = await checkTypes(ctx, doc);
    const controlErrors = readOrNull(
        'controls',
        () => buildRunTable(doc.parsed, services.getSchemas()).controlErrors,
    );
    const own = [
        ...doc.validation.diagnostics,
        ...(controlErrors ?? []),
        ...tracks.diagnostics,
    ];
    const typeErrors = readOrNull('type errors', () =>
        new TscDiagnosticReader(
            doc,
            own,
            tracks.kinds,
            tracks.voidValueBindings,
        ).read(tsc),
    );
    const isWhole = !failed && controlErrors !== null && typeErrors !== null;
    return {
        items: withoutRepeats([
            ...toDiagnostics(doc, own),
            ...(typeErrors ?? []),
            ...(isWhole
                ? []
                : toDiagnostics(
                      doc,
                      [FAILED_CHECK],
                      DiagnosticSeverity.Warning,
                  )),
        ]),
        kind: 'full',
    };
}
