import { isTrackStatement, type SourceSpan, type Statement } from '../ast';
import { collapsedCommentSpan } from '../controls/bindingGroups';
import { oncePer } from '../oncePer';
import type { BrokenStatement, ParseResult } from '../parser';
import { buildScopes } from '../scope';
import { collectSlotDeps, type SlotNames } from './deps';
import { statementEffects } from './effects';
import { resolveEffects } from './resolveEffects';
import { recoverBrokenIdentity, SlotIds, slotIdentity } from './identity';
import { isTrackSlotKind, NO_DEPENDENCIES, type SlotShape } from './types';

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

type MutableShape = {
    -readonly [K in keyof SlotShape]: SlotShape[K];
};

function slotNames(shapes: readonly SlotShape[]): SlotNames {
    const consts = new Map<string, string[]>();
    const tracks = new Map<string, string>();
    const types = new Map<string, string>();
    const claim = (into: Map<string, string>, name: string, id: string) => {
        if (!into.has(name)) {
            into.set(name, id);
        }
    };
    for (const shape of shapes) {
        if (shape.kind === 'const' || shape.kind === 'statement') {
            for (const name of shape.declaredNames) {
                const declarers = consts.get(name) ?? [];
                if (!declarers.includes(shape.id)) {
                    declarers.push(shape.id);
                }
                consts.set(name, declarers);
            }
        } else if (shape.name && isTrackSlotKind(shape.kind)) {
            claim(tracks, shape.name, shape.id);
        } else if (shape.name && shape.kind === 'type') {
            claim(types, shape.name, shape.id);
        }
    }
    return { consts, tracks, types };
}

/**
 * Adds the dependencies that follow from mutation: a slot that reads a
 * binding depends on every earlier slot that writes it, and each non-track
 * slot lists the declaration slots it writes into.
 */
function addMutationEdges(
    shapes: MutableShape[],
    parsed: ParseResult,
    names: SlotNames,
): void {
    const scopes = buildScopes(parsed.program);
    const running = shapes.filter(
        (shape): shape is MutableShape & { node: Statement } =>
            shape.node !== null && shape.kind !== 'type',
    );
    const resolved = resolveEffects(
        running.map((shape) => ({
            declaredNames: shape.declaredNames,
            direct: statementEffects(shape.node, scopes),
            node: shape.node,
        })),
        scopes,
    );
    const writersOf = new Map<string, string[]>();
    running.forEach((shape, index) => {
        const { reads, writes } = resolved[index];
        const consts = new Set(shape.deps.consts);
        for (const name of reads) {
            for (const writer of writersOf.get(name) ?? []) {
                if (writer !== shape.id) {
                    consts.add(writer);
                }
            }
        }
        if (consts.size !== shape.deps.consts.length) {
            shape.deps = { ...shape.deps, consts: [...consts] };
        }
        if (isTrackStatement(shape.node)) {
            return;
        }
        const written = new Set(writes);
        if (shape.kind === 'statement') {
            shape.declaredNames.forEach((name) => written.add(name));
        }
        const mutated = new Set<string>();
        for (const name of written) {
            const owners = names.consts.get(name) ?? [];
            if (owners.includes(shape.id)) {
                continue;
            }
            owners.forEach((owner) => mutated.add(owner));
            const writers = writersOf.get(name) ?? [];
            if (!writers.includes(shape.id)) {
                writers.push(shape.id);
            }
            writersOf.set(name, writers);
        }
        shape.mutatedConsts = [...mutated];
    });
}

/**
 * The slots of `parsed` with everything that follows from its text alone:
 * IDs, kinds, spans, and the dependencies between them.
 */
export const slotShapes = oncePer(
    (parsed: ParseResult): readonly SlotShape[] => {
        const { comments, program, source } = parsed;
        const scopes = buildScopes(program);
        const ids = new SlotIds();
        const shapes = slotPieces(parsed).map((piece): MutableShape => {
            const span: SourceSpan = { end: piece.end, start: piece.start };
            const sourceText = source.slice(span.start, span.end);
            const shared = {
                broken: piece.broken,
                deps: NO_DEPENDENCIES,
                mutatedConsts: [] as readonly string[],
                node: piece.node,
                sourceText,
                span,
            };
            if (!piece.node) {
                const loose = program.body.filter(
                    (stmt) => stmt.start >= span.start && stmt.start < span.end,
                );
                const found = recoverBrokenIdentity(sourceText, loose, scopes);
                return {
                    ...shared,
                    declaredNames: found?.declaredNames ?? [],
                    fullSpan: span,
                    hoisted: false,
                    id: found ? ids.take(found.key) : ids.takeBroken(),
                    kind: found?.kind ?? 'broken',
                    name: found?.name ?? null,
                };
            }
            const found = slotIdentity(piece.node, scopes);
            const collapsed =
                found.collapsible &&
                collapsedCommentSpan(source, comments, found.collapsible);
            return {
                ...shared,
                declaredNames: found.declaredNames,
                fullSpan: collapsed
                    ? {
                          end: span.end,
                          start: Math.min(collapsed.start, span.start),
                      }
                    : span,
                hoisted: found.hoisted,
                id: ids.take(found.key),
                kind: found.kind,
                name: found.name,
            };
        });
        const names = slotNames(shapes);
        for (const shape of shapes) {
            if (shape.node) {
                shape.deps = collectSlotDeps(
                    shape.id,
                    shape.node,
                    scopes,
                    names,
                );
            }
        }
        addMutationEdges(shapes, parsed, names);
        return shapes;
    },
);
