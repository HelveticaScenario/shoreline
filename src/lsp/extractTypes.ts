import { fileURLToPath } from 'node:url';
import { SpanMapFeature } from 'typescript-7/ast';
import { TypeFlags, TypeFormatFlags, type Type } from 'typescript-7/async';
import {
    GENERATED_NAMES,
    type Binding,
    type ShorelineNode,
} from '@shoreline/lang';
import { PLAIN_TYPE_FLAGS, type CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { RemoteNodes } from './remoteNodes';

async function isPlainType(type: Type | undefined): Promise<boolean> {
    if (!type) {
        return false;
    }
    if (type.isUnionType()) {
        const parts = await Promise.all(
            (await type.getTypes()).map(isPlainType),
        );
        return parts.every(Boolean);
    }
    return (type.flags & PLAIN_TYPE_FLAGS) !== 0;
}

/** Those of `bindings` whose type has only text, numbers, booleans and nothing. */
export async function plainNames(
    context: CheckerContext,
    doc: OpenDocumentState,
    bindings: ReadonlySet<Binding>,
): Promise<Set<Binding>> {
    const placed = [...bindings].flatMap((binding) => {
        const position = context.toVirtual(
            binding.node.start,
            SpanMapFeature.Hover,
        );
        return position === null ? [] : [{ binding, position }];
    });
    if (placed.length === 0) {
        return new Set();
    }
    const types = await context.checker.getTypeAtPosition(
        fileURLToPath(doc.virtualUri),
        placed.map(({ position }) => position),
    );
    const isPlain = await Promise.all(types.map(isPlainType));
    return new Set(
        placed.filter((_, i) => isPlain[i]).map(({ binding }) => binding),
    );
}

/** Types as they can be written in the patch, where they can. */
export interface WrittenTypes {
    of: (name: ShorelineNode) => string | null;
    /** The type that the code around a value gives it. */
    expected: string | null;
}

export const NO_TYPES: WrittenTypes = { expected: null, of: () => null };

async function writtenType(
    { checker }: CheckerContext,
    type: Type | undefined,
): Promise<string | null> {
    if (!type || type.flags & TypeFlags.Any) {
        return null;
    }
    const text = await checker.typeToString(
        type,
        undefined,
        TypeFormatFlags.NoTruncation,
    );
    return text.search(GENERATED_NAMES) !== -1 ? null : text;
}

/** The types of `names`, and what the code around `value` expects of it. */
export async function readTypes(
    context: CheckerContext,
    doc: OpenDocumentState,
    names: readonly ShorelineNode[],
    value: ShorelineNode | null,
): Promise<WrittenTypes> {
    const { checker } = context;
    const at = (offset: number) =>
        context.toVirtual(offset, SpanMapFeature.Hover);
    const placed = names.flatMap((name) => {
        const position = name.type.endsWith('Pattern') ? null : at(name.start);
        return position === null ? [] : [{ name, position }];
    });
    const nodes = new RemoteNodes(context);
    // The checker knows a pattern by its node, and a name by where it is.
    const patterns = names.flatMap((name) => {
        const node = name.type.endsWith('Pattern') ? nodes.of(name) : null;
        return node ? [{ name, node }] : [];
    });
    const node = value && nodes.of(value);
    const [types, patternTypes, expected] = await Promise.all([
        placed.length > 0
            ? checker.getTypeAtPosition(
                  fileURLToPath(doc.virtualUri),
                  placed.map(({ position }) => position),
              )
            : [],
        patterns.length > 0
            ? checker.getTypeAtLocation(patterns.map((one) => one.node))
            : [],
        node
            ? checker.getContextualType(
                  node as Parameters<typeof checker.getContextualType>[0],
              )
            : undefined,
    ]);
    const [expectedText, ...texts] = await Promise.all(
        [expected, ...types, ...patternTypes].map((type) =>
            writtenType(context, type),
        ),
    );
    const byName = new Map(
        [...placed, ...patterns].map(({ name }, i) => [name, texts[i] ?? null]),
    );
    return {
        expected: expectedText ?? null,
        of: (name) => byName.get(name) ?? null,
    };
}
