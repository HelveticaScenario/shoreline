import { isTrackStatement, type Statement } from '../ast';
import { parseShoreline } from '../parser';
import { committedWith, type DiffContext } from './context';
import { diffAndSpliceExpr, diffAndSpliceRoot } from './expressions';
import type { DirtySlotFacet, SplicedSlotResult } from './ids';
import { resolveBuiltinParamName, type FacetParamResolver } from './params';
import { canonicalEqual, statementRootExpressions } from './syntax';
import { diffAndSpliceTrack } from './tracks';

/**
 * Slot texts parsed lately. Each status update diffs the same committed and
 * live text of every dirty slot again, and the patch's own parse cache is
 * kept for whole patches.
 */
const statementCache = new Map<string, Statement | null>();
const STATEMENT_CACHE_LIMIT = 64;

/** The one statement `source` holds, or null when it holds another number or does not parse. */
function parseSingleStatement(source: string): Statement | null {
    const cached = statementCache.get(source);
    if (cached !== undefined) {
        statementCache.delete(source);
        statementCache.set(source, cached);
        return cached;
    }
    const parsed = parseShoreline(source, { cache: false });
    const statement =
        parsed.diagnostics.length > 0 ||
        parsed.broken.length > 0 ||
        parsed.program.body.length !== 1
            ? null
            : parsed.program.body[0];
    statementCache.set(source, statement);
    if (statementCache.size > STATEMENT_CACHE_LIMIT) {
        statementCache.delete(statementCache.keys().next().value!);
    }
    return statement;
}

/**
 * Diffs the two statements and returns the committed one with the selected
 * facets spliced in. Statements with nothing to line up are one facet, the
 * whole slot.
 */
function diffAndSplice(
    ctx: DiffContext,
    cStmt: Statement | null,
    lStmt: Statement | null,
): string {
    const whole = (): string => {
        ctx.facets.push({
            committedSpan: { end: ctx.committedSource.length, start: 0 },
            committedText: ctx.committedSource,
            facetId: ctx.slotId,
            facetKey: null,
            kind: 'structural',
            label: 'slot',
            slotId: ctx.slotId,
            span: {
                end: ctx.liveSource.length + ctx.liveOffset,
                start: ctx.liveOffset,
            },
        });
        return ctx.committedSource;
    };
    if (!cStmt || !lStmt || cStmt.type !== lStmt.type) {
        return whole();
    }
    if (isTrackStatement(cStmt) && isTrackStatement(lStmt)) {
        return diffAndSpliceTrack(cStmt, lStmt, ctx);
    }
    const exprs = statementRootExpressions(cStmt, lStmt);
    if (!exprs) {
        return canonicalEqual(cStmt, lStmt) ? ctx.committedSource : whole();
    }
    const { cExpr, lExpr } = exprs;
    const text = diffAndSpliceRoot(cExpr, lExpr, 'value', ctx);
    return ctx.selected
        ? committedWith(ctx, { end: ctx.committedSource.length, start: 0 }, [
              { end: cExpr.end, start: cExpr.start, text },
          ])
        : ctx.committedSource;
}

function runDiff(
    committedSource: string,
    liveSource: string,
    slotId: string,
    liveOffset: number,
    selected: ReadonlySet<string> | null,
    resolveParamName: FacetParamResolver = resolveBuiltinParamName,
): { ctx: DiffContext; text: string } {
    const ctx: DiffContext = {
        applied: new Set(),
        committedSource,
        diffExpr: (cNode, lNode, prefix, label) =>
            diffAndSpliceExpr(cNode, lNode, prefix, label, ctx),
        facets: [],
        liveOffset,
        liveSource,
        resolveParamName,
        selected,
        slotId,
    };
    const text = diffAndSplice(
        ctx,
        parseSingleStatement(committedSource),
        parseSingleStatement(liveSource),
    );
    return { ctx, text };
}

/** What of a slot's live source differs from its committed running source. */
export function diffSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    liveSlotOffset = 0,
    resolveParamName?: FacetParamResolver,
): readonly DirtySlotFacet[] {
    return committedSource === liveSource
        ? []
        : runDiff(
              committedSource,
              liveSource,
              slotId,
              liveSlotOffset,
              null,
              resolveParamName,
          ).ctx.facets;
}

/**
 * Overlays the dirty facets `selected` covers from `liveSource` onto
 * `committedSource`, leaving every other dirty facet as it was committed. A
 * splice that would not parse leaves the committed source as it is.
 */
export function spliceSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    selected: ReadonlySet<string>,
    resolveParamName?: FacetParamResolver,
): SplicedSlotResult {
    const { ctx, text } = runDiff(
        committedSource,
        liveSource,
        slotId,
        0,
        selected,
        resolveParamName,
    );
    if (
        ctx.applied.size === 0 ||
        text === committedSource ||
        !parseSingleStatement(text)
    ) {
        return { changed: false, sourceText: committedSource };
    }
    const isWhole = ctx.facets.every((f) => ctx.applied.has(f.facetId));
    return { changed: true, sourceText: isWhole ? liveSource : text };
}
