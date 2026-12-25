import { isTrackStatement, type Statement, type TrackStatement } from '../ast';
import { parseShoreline } from '../parser';
import { labelParts } from '../trackLabels';
import { reportFacet, type DiffContext } from './context';
import { diffExpr, diffRoot } from './expressions';
import type { DirtySlotFacet } from './ids';
import { resolveBuiltinParamName, type FacetParamResolver } from './params';
import { canonicalEqual, statementRootExpressions } from './syntax';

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
 * Diffs two track statements: mute/solo (`state`), the `$group`/`$bus`
 * suffix (`routing`), and the body.
 */
function diffTrack(
    { body: cBody, label: cLabel }: TrackStatement,
    { body: lBody, label: lLabel }: TrackStatement,
    ctx: DiffContext,
): void {
    const cParts = labelParts(cLabel.raw);
    const lParts = labelParts(lLabel.raw);
    const cNameEnd = cLabel.start + cParts.prefixLength + cParts.name.length;
    const lNameEnd = lLabel.start + lParts.prefixLength + lParts.name.length;
    const { mute, solo } = lParts.state;
    if (cParts.state.mute !== mute || cParts.state.solo !== solo) {
        reportFacet(
            ctx,
            'state',
            'modified',
            solo ? 'solo' : mute ? 'mute' : 'mute/solo',
            { end: lNameEnd, start: lLabel.start },
            { end: cNameEnd, start: cLabel.start },
        );
    }
    if (cParts.suffix !== lParts.suffix) {
        const isAdded = cParts.suffix === null;
        reportFacet(
            ctx,
            'routing',
            lParts.suffix === null ? 'removed' : isAdded ? 'added' : 'modified',
            'routing',
            { end: lLabel.end, start: lNameEnd },
            isAdded ? null : { end: cLabel.end, start: cNameEnd },
        );
    }
    diffRoot(cBody, lBody, 'body', ctx);
}

/**
 * Diffs two statements. Those with nothing to line up are one facet, the whole
 * slot.
 */
function diffStatements(
    cStmt: Statement | null,
    lStmt: Statement | null,
    ctx: DiffContext,
): void {
    if (cStmt && lStmt) {
        if (isTrackStatement(cStmt) && isTrackStatement(lStmt)) {
            diffTrack(cStmt, lStmt, ctx);
            return;
        }
        const exprs = statementRootExpressions(cStmt, lStmt);
        if (exprs) {
            diffRoot(exprs.cExpr, exprs.lExpr, 'value', ctx);
            return;
        }
        if (canonicalEqual(cStmt, lStmt)) {
            return;
        }
    }
    const { committedSource, liveOffset, liveSource, slotId } = ctx;
    ctx.facets.push({
        committedSpan: { end: committedSource.length, start: 0 },
        committedText: committedSource,
        facetId: slotId,
        facetKey: null,
        kind: 'structural',
        label: 'slot',
        slotId,
        span: { end: liveSource.length + liveOffset, start: liveOffset },
    });
}

/** What of a slot's live source differs from its committed running source. */
export function diffSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    liveOffset = 0,
    resolveParamName: FacetParamResolver = resolveBuiltinParamName,
): readonly DirtySlotFacet[] {
    if (committedSource === liveSource) {
        return [];
    }
    const ctx: DiffContext = {
        committedSource,
        diffExpr: (cNode, lNode, prefix, label) =>
            diffExpr(cNode, lNode, prefix, label, ctx),
        facets: [],
        liveOffset,
        liveSource,
        resolveParamName,
        slotId,
    };
    diffStatements(
        parseSingleStatement(committedSource),
        parseSingleStatement(liveSource),
        ctx,
    );
    return ctx.facets;
}
