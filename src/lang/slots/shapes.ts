import type { SourceSpan, Statement } from '../ast';
import { oncePer } from '../oncePer';
import type { BrokenStatement, ParseResult } from '../parser';
import { buildScopes } from '../scope';
import { recoverBrokenIdentity, SlotIds, slotIdentity } from './identity';
import type { PatchSlotNode } from './types';

/** A top-level statement, or a stretch of text that does not parse. */
export interface SlotPiece extends SourceSpan {
    readonly node: Statement | null;
    readonly broken: BrokenStatement | null;
}

/**
 * The patch's top-level slots, in source order: each broken stretch of text,
 * and each statement outside one.
 */
export const slotPieces = oncePer(
    ({ broken, program }: ParseResult): readonly SlotPiece[] =>
        [
            ...broken.map((span) => ({
                broken: span,
                end: span.end,
                node: null,
                start: span.start,
            })),
            ...program.body
                .filter(
                    ({ start }) =>
                        !broken.some((b) => b.start <= start && start < b.end),
                )
                .map((node) => ({
                    broken: null,
                    end: node.end,
                    node,
                    start: node.start,
                })),
        ].sort((a, b) => a.start - b.start),
);

/** The slots of `parsed`, in source order. */
export const patchSlots = oncePer(
    (parsed: ParseResult): readonly PatchSlotNode[] => {
        const { program, source } = parsed;
        const scopes = buildScopes(program);
        const ids = new SlotIds();
        return slotPieces(parsed).map(({ broken, end, node, start }) => {
            const sourceText = source.slice(start, end);
            const found = node
                ? slotIdentity(node, scopes)
                : recoverBrokenIdentity(
                      sourceText,
                      program.body.filter(
                          (stmt) => stmt.start >= start && stmt.start < end,
                      ),
                      scopes,
                  );
            return {
                broken,
                declaredNames: found?.declaredNames ?? [],
                id: found ? ids.take(found.key) : ids.takeBroken(),
                kind: found?.kind ?? ('broken' as const),
                name: found?.name ?? null,
                node,
                sourceText,
                span: { end, start },
            };
        });
    },
);
