import { isTrackStatement, type Statement } from '../ast';
import { parseShoreline } from '../parser';
import { committedText, committedWith, type DiffContext } from './context';
import { diffAndSpliceExpr } from './expressions';
import type { SlotFacetDiff, SplicedSlotResult } from './ids';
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

interface SlotStatementOutcome {
    ctx: DiffContext;
    synthesized: string;
    wholeSlotStructural: boolean;
}

function runSlotStatementDiffOrSplice(
    committedSource: string,
    liveSource: string,
    slotId: string,
    liveOffset: number,
    selected: ReadonlySet<string> | null,
    resolveParamName: FacetParamResolver = resolveBuiltinParamName,
): SlotStatementOutcome {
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
        structural: false,
    };
    const unchanged = (): SlotStatementOutcome => ({
        ctx,
        synthesized: committedSource,
        wholeSlotStructural: false,
    });
    const structuralFallback = (): SlotStatementOutcome => {
        ctx.structural = true;
        ctx.facets.push({
            facetId: slotId,
            facetKey: null,
            kind: 'structural',
            label: 'slot',
            slotId,
            span: { end: liveSource.length + liveOffset, start: liveOffset },
        });
        return { ...unchanged(), wholeSlotStructural: true };
    };

    const cStmt = parseSingleStatement(committedSource);
    const lStmt = parseSingleStatement(liveSource);
    if (!cStmt || !lStmt || cStmt.type !== lStmt.type) {
        return structuralFallback();
    }
    if (isTrackStatement(cStmt) && isTrackStatement(lStmt)) {
        return {
            ...unchanged(),
            synthesized: diffAndSpliceTrack(cStmt, lStmt, ctx),
        };
    }
    const exprs = statementRootExpressions(cStmt, lStmt);
    if (!exprs) {
        return canonicalEqual(cStmt, lStmt)
            ? unchanged()
            : structuralFallback();
    }
    const nextExpr = diffAndSpliceExpr(
        exprs.cExpr,
        exprs.lExpr,
        '',
        'value',
        ctx,
    );
    if (!selected || nextExpr === committedText(ctx, exprs.cExpr)) {
        return unchanged();
    }
    return {
        ...unchanged(),
        synthesized: committedWith(
            ctx,
            { end: committedSource.length, start: 0 },
            [
                {
                    end: exprs.cExpr.end,
                    start: exprs.cExpr.start,
                    text: nextExpr,
                },
            ],
        ),
    };
}

/**
 * Computes the granular semantic diff between a slot's committed running
 * source and its live editor source.
 */
export function diffSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    liveSlotOffset = 0,
    resolveParamName?: FacetParamResolver,
): SlotFacetDiff {
    if (committedSource === liveSource) {
        return { facets: [], structural: false };
    }
    const { ctx } = runSlotStatementDiffOrSplice(
        committedSource,
        liveSource,
        slotId,
        liveSlotOffset,
        null,
        resolveParamName,
    );
    return { facets: ctx.facets, structural: ctx.structural };
}

/**
 * Overlays ONLY the dirty semantic facets covered by `allowedClaimIds` from
 * `liveSource` onto `committedSource`, leaving every other dirty facet
 * untouched. A splice that would not parse leaves the committed source as it is.
 */
export function spliceSlotFacets(
    committedSource: string,
    liveSource: string,
    slotId: string,
    allowedClaimIds: ReadonlySet<string>,
    resolveParamName?: FacetParamResolver,
): SplicedSlotResult {
    const keep = (
        remainingFacetIds: readonly string[],
        fullyApplied: boolean,
    ): SplicedSlotResult => ({
        appliedFacetIds: [],
        changed: false,
        fullyApplied,
        remainingFacetIds,
        sourceText: committedSource,
    });
    if (committedSource === liveSource) {
        return keep([], true);
    }

    // Whole-slot ownership applies `liveSource` directly.
    if (allowedClaimIds.has(slotId)) {
        const diff = diffSlotFacets(
            committedSource,
            liveSource,
            slotId,
            0,
            resolveParamName,
        );
        return {
            appliedFacetIds: [slotId, ...diff.facets.map((f) => f.facetId)],
            changed: true,
            fullyApplied: true,
            remainingFacetIds: [],
            sourceText: liveSource,
        };
    }

    const { ctx, synthesized, wholeSlotStructural } =
        runSlotStatementDiffOrSplice(
            committedSource,
            liveSource,
            slotId,
            0,
            allowedClaimIds,
            resolveParamName,
        );
    if (wholeSlotStructural) {
        return keep([slotId], false);
    }
    const remainingFacetIds = ctx.facets
        .filter((f) => !ctx.applied.has(f.facetId))
        .map((f) => f.facetId);
    if (ctx.applied.size === 0 || synthesized === committedSource) {
        return keep(remainingFacetIds, remainingFacetIds.length === 0);
    }
    if (!parseSingleStatement(synthesized)) {
        return keep(
            ctx.facets.map((f) => f.facetId),
            false,
        );
    }
    const fullyApplied = remainingFacetIds.length === 0;
    return {
        appliedFacetIds: [...ctx.applied],
        changed: true,
        fullyApplied,
        remainingFacetIds,
        sourceText: fullyApplied ? liveSource : synthesized,
    };
}
