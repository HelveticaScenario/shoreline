import type { SourceSpan, Statement } from '../ast';
import { oncePer } from '../oncePer';
import type { BrokenStatement, ParseResult } from '../parser';
import { buildScopes } from '../scope';
import { readSlots, type SlotNames } from './deps';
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

/** The slots that declare each value name, in source order. */
function declarersByName(
    slots: readonly Omit<PatchSlotNode, 'deps'>[],
): SlotNames {
    const declarers = new Map<string, string[]>();
    for (const { declaredNames, id } of slots) {
        for (const name of declaredNames) {
            const ids = declarers.get(name) ?? [];
            ids.push(id);
            declarers.set(name, ids);
        }
    }
    return declarers;
}

/** The slots of `parsed`, in source order, and the names each one reads. */
export const patchSlots = oncePer(
    (parsed: ParseResult): readonly PatchSlotNode[] => {
        const { program, source } = parsed;
        const scopes = buildScopes(program);
        const ids = new SlotIds();
        const slots = slotPieces(parsed).map(({ broken, end, node, start }) => {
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
                hoisted: node !== null && found !== null && found.hoisted,
                id: found ? ids.take(found.key) : ids.takeBroken(),
                key: found?.key ?? 'broken',
                kind: found?.kind ?? ('broken' as const),
                name: found?.name ?? null,
                node,
                sourceText,
                span: { end, start },
            };
        });
        const names = declarersByName(slots);
        return slots.map((slot) => ({
            ...slot,
            deps: {
                consts: slot.node
                    ? readSlots(slot.id, slot.node, scopes, names)
                    : [],
            },
        }));
    },
);
