import {
    isNode,
    walkAst,
    type ShorelineNode,
    type SourceSpan,
} from '@shoreline/lang';
import { arraySlotOf } from '../../shared/dsl/outputResolutionRule';
import type { SignalSiteTables } from '../../shared/dsl/signalSites';
import type { DocumentStore, OpenDocumentState } from '../documentStore';
import type { RunRecords } from '../protocol';
import { anchorOf } from './calls';
import { collectSignalSites } from './collectSites';
import { ANY_TYPE } from './typeReader';
import type { SignalSite } from './types';

/** Text of the patch that a run told something about. */
interface RunSpan extends SourceSpan {
    text: string;
}

/** A value whose outputs a run chose. */
interface RunFill extends RunSpan {
    slot: string;
    outputs: string[];
    insertable: boolean;
}

/** A module call every run of which built a mono module. */
interface MonoCall extends RunSpan {
    module: string;
}

/** A run's records at the text they tell about, as the run read it. */
interface PlacedRun {
    fills: readonly RunFill[];
    monoCalls: readonly MonoCall[];
}

/** What a run tells about the text a patch has now. */
export interface RunResults {
    /** What the run chose for the value at `site`. */
    fillOf(site: SignalSite): RunFill | undefined;
    /** Whether `site` folds, given the files the run found mono. */
    folds(site: SignalSite): boolean;
}

/** Each run's records, placed in the first text read that parses whole. */
const placedRuns = new WeakMap<RunRecords, PlacedRun>();

function fillKey(start: number, end: number, slot: string): string {
    return `${start}:${end}:${slot}`;
}

function callKey(start: number, end: number, module: string): string {
    return `${start}:${end}:${module}`;
}

/**
 * The site a record was made at. A record for an element of an array that is
 * not written as a literal belongs to the site of the whole array.
 */
export function siteOfRecord(
    sites: readonly SignalSite[],
    record: { anchor: number; slot: string },
): SignalSite | undefined {
    const atCall = sites.filter((s) => s.anchor === record.anchor);
    for (
        let slot: string | undefined = record.slot;
        slot !== undefined;
        slot = arraySlotOf(slot)
    ) {
        const site = atCall.find((s) => s.slot === slot);
        if (site) {
            return site;
        }
    }
    return undefined;
}

/** Every call of the patch, by the position V8 names it by. */
function callSpans(program: ShorelineNode): Map<number, SourceSpan> {
    const spans = new Map<number, SourceSpan>();
    walkAst(program, (node) => {
        if (node.type === 'CallExpression' && isNode(node.callee)) {
            spans.set(anchorOf(node), { end: node.end, start: node.start });
        }
    });
    return spans;
}

function placeRun(
    docs: DocumentStore,
    doc: OpenDocumentState,
    records: RunRecords,
    tables: SignalSiteTables,
): PlacedRun {
    const { program } = doc.parsed;
    const mapped = (offset: number) =>
        docs.mapOffsetSince(doc.uri, records.version, offset);
    /**
     * Where `span` was when the run read it, if it has not changed since and
     * is as far from `anchor` as it was from `ranAnchor`.
     */
    const asRun = (
        { end, start }: SourceSpan,
        anchor: number,
        ranAnchor: number,
    ): RunSpan | null => {
        const moved = anchor - ranAnchor;
        for (let offset = start; offset < end; offset++) {
            if (mapped(offset - moved) !== offset) {
                return null;
            }
        }
        return {
            end: end - moved,
            start: start - moved,
            text: doc.text.slice(start, end),
        };
    };

    const everything = { end: doc.text.length, start: 0 };
    const sites = collectSignalSites(
        program,
        () => ANY_TYPE,
        tables,
        everything,
    );
    const fills = new Map<SignalSite, RunFill>();
    for (const { callAnchor, output, slot } of records.outputs) {
        const anchor = mapped(callAnchor);
        const site =
            anchor === null ? undefined : siteOfRecord(sites, { anchor, slot });
        if (!site) {
            continue;
        }
        let fill = fills.get(site);
        if (!fill) {
            const ran = asRun(site, site.anchor, callAnchor);
            if (!ran) {
                continue;
            }
            fill = {
                ...ran,
                insertable: site.insertable,
                outputs: [],
                slot: site.slot,
            };
            fills.set(site, fill);
        }
        if (!fill.outputs.includes(output)) {
            fill.outputs.push(output);
        }
        // An element's record names what the element stands for, which
        // cannot be written after the array it sits in.
        fill.insertable &&= slot === site.slot;
    }

    const spans = callSpans(program);
    const monoCalls = new Map<string, MonoCall | null>();
    for (const { callAnchor, channels, module } of records.mono) {
        const anchor = mapped(callAnchor);
        const span = anchor === null ? undefined : spans.get(anchor);
        if (anchor === null || !span) {
            continue;
        }
        const key = callKey(span.start, span.end, module);
        const ran =
            channels === 'mono' && monoCalls.get(key) !== null
                ? asRun(span, anchor, callAnchor)
                : null;
        monoCalls.set(key, ran && { ...ran, module });
    }
    return {
        fills: [...fills.values()],
        monoCalls: [...monoCalls.values()].filter((call) => call !== null),
    };
}

/**
 * What the last run tells about `doc`, the document's current text. Its records move with the text they
 * were made from, and stand only while that reads as it did.
 */
export function runResults(
    docs: DocumentStore,
    doc: OpenDocumentState,
    records: RunRecords | null,
    tables: SignalSiteTables,
): RunResults {
    if (!records) {
        return { fillOf: () => undefined, folds: ({ fold }) => fold };
    }
    let placed = placedRuns.get(records);
    if (!placed) {
        placed = placeRun(docs, doc, records, tables);
        // A statement that does not parse holds no calls to place records at,
        // and may parse again.
        if (!doc.parsed.recovered) {
            placedRuns.set(records, placed);
        }
    }
    const mapped = (offset: number) =>
        docs.mapOffsetSince(doc.uri, records.version, offset);
    /** Where `span` is in the patch, if its text is as it was. */
    const current = ({ end, start, text }: RunSpan): SourceSpan | null => {
        const from = mapped(start);
        const last = mapped(end - 1);
        return from !== null &&
            last !== null &&
            doc.text.slice(from, last + 1) === text
            ? { end: last + 1, start: from }
            : null;
    };

    const fills = new Map<string, RunFill>();
    for (const fill of placed.fills) {
        const span = current(fill);
        if (span) {
            fills.set(fillKey(span.start, span.end, fill.slot), fill);
        }
    }
    const mono = new Set<string>();
    for (const call of placed.monoCalls) {
        const span = current(call);
        if (span) {
            mono.add(callKey(span.start, span.end, call.module));
        }
    }
    return {
        fillOf: ({ end, slot, start }) => fills.get(fillKey(start, end, slot)),
        folds: ({ fold, foldCalls }) =>
            fold &&
            !foldCalls?.every(({ end, module, start }) =>
                mono.has(callKey(start, end, module)),
            ),
    };
}
