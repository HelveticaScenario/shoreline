import {
    LSPErrorCodes,
    ResponseError,
    type InlayHint,
    type InlayHintParams,
    type Position,
} from 'vscode-languageserver-protocol';
import { HINT_TIMEOUT_MS } from './checker';
import { offsetRangeFromLspRange } from './lspHelpers';
import type { RequestContext } from './serverServices';
import { collectSignalSites } from './signalSites/collectSites';
import { runResults } from './signalSites/runResults';
import { walkWithTypes } from './signalSites/typeReader';
import type { SignalSite } from './signalSites/types';
import { signalSiteTablesOf } from './siteTables';

function hint(
    position: Position,
    outputs: readonly string[],
    insertable: boolean,
    fold: boolean,
): InlayHint {
    const mono = fold ? '.mono()' : '';
    const label =
        outputs.length === 0
            ? mono
            : outputs.map((output) => `._${output}${mono}`).join(' | ');
    return {
        label,
        position,
        ...(fold && { tooltip: 'Folds a stereo signal to mono here' }),
        // Accepting the hint writes it into the code, where at most one
        // output can be written after the value.
        ...(outputs.length <= 1 &&
            insertable && {
                textEdits: [
                    {
                        newText: label,
                        range: { end: position, start: position },
                    },
                ],
            }),
    };
}

/**
 * The output each module root stands for where it is used, and a fold where
 * what may be stereo is read as mono: `$saw(seq‹._cv›)`,
 * `$enosc(pair‹.mono()›)`. An output the checker cannot name comes from the
 * last run, and so does whether a file a module plays is mono.
 */
export async function handleInlayHint(
    { services, signal }: RequestContext,
    { range, textDocument }: InlayHintParams,
): Promise<InlayHint[]> {
    const { checker, docs } = services;
    const doc = docs.get(textDocument.uri);
    if (!doc) {
        return [];
    }
    const tables = signalSiteTablesOf(services.getSchemas());
    const span = offsetRangeFromLspRange(doc.lines, range);
    const sites = await walkWithTypes(
        (typeOf) =>
            collectSignalSites(doc.parsed.program, typeOf, tables, span),
        (ask) =>
            checker.withChecker(
                doc,
                { signal, timeoutMs: HINT_TIMEOUT_MS },
                ask,
            ),
    );
    // A run's records are found in the current text, which `doc` must be.
    if (docs.get(doc.uri) !== doc) {
        throw new ResponseError(
            LSPErrorCodes.ContentModified,
            'The patch has changed',
        );
    }
    const run = runResults(docs, doc, services.getRunRecords(doc.uri), tables);
    return sites.flatMap((site: SignalSite) => {
        const { output } = site;
        const fill = output === null ? run.fillOf(site) : undefined;
        const outputs = fill?.outputs ?? (output ? [output] : []);
        const fold = run.folds(site);
        const insertable = fill
            ? fill.insertable
            : output !== null && site.insertable;
        return outputs.length > 0 || fold
            ? [hint(doc.lines.positionAt(site.end), outputs, insertable, fold)]
            : [];
    });
}
