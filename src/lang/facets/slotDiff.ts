import { isTrackStatement, type Statement, type TrackStatement } from '../ast';
import { keepingLast } from '../keepingLast';
import { parseShoreline } from '../parser';
import { labelParts } from '../trackLabels';
import { reportFacet, type DiffContext } from './context';
import { diffExpr, diffRoot } from './expressions';
import type { DirtySlotFacet } from './ids';
import { createFacetParamResolver, type FacetParamResolver } from './params';
import { canonicalEqual, statementRootExpressions } from './syntax';

/**
 * The one statement a text holds, or null when it holds another number or does
 * not parse. A status update reads the played and live text of every changed
 * statement again, so those of a few hundred are kept, apart from the parse
 * cache, which holds whole patches.
 */
const parseSingleStatement = keepingLast(1024, (source): Statement | null => {
    const { broken, diagnostics, program } = parseShoreline(source, {
        cache: false,
    });
    return diagnostics.length > 0 ||
        broken.length > 0 ||
        program.body.length !== 1
        ? null
        : program.body[0];
});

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
            cParts.state.mute === mute
                ? 'solo'
                : cParts.state.solo === solo
                  ? 'mute'
                  : 'mute/solo',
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
    diffRoot(cBody, lBody, 'source', ctx);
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
    paramsOf: FacetParamResolver = createFacetParamResolver(),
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
        paramsOf,
        slotId,
    };
    diffStatements(
        parseSingleStatement(committedSource),
        parseSingleStatement(liveSource),
        ctx,
    );
    return ctx.facets;
}
