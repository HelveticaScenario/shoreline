import type {
    Node,
    NodeArray,
    TypeElement,
    TypeNode,
    TypeReferenceNode,
} from 'typescript-7/ast';
import {
    isArrayTypeNode,
    isNamedTupleMember,
    isOptionalTypeNode,
    isPropertySignatureDeclaration,
    isTupleTypeNode,
    isTypeLiteralNode,
    isTypeReferenceNode,
} from 'typescript-7/ast/is';
import type { DocHints } from './docHints';
import {
    declarationsOf,
    entityText,
    memberName,
    typeParts,
    type LibDeclarations,
} from './libNodes';
import type { SlotStep } from '@shoreline/lang';

/**
 * A slot inside an argument that takes a signal, with the hints of the deepest
 * member on its path that states any, or none when no member on it does.
 */
export interface ApiSlot {
    hints?: DocHints;
}

/**
 * A part of a type a step reaches: its type, or `signal` for an element of a
 * `Poly` or `LaneSum`, with a member's own doc hints.
 */
interface SlotChild {
    type: TypeNode | 'signal';
    hints?: DocHints;
}

/** What a slot walk asks of the type reader. */
interface SlotReader {
    isSignal(type: TypeNode): boolean;
    /** The range and default a member's own docs state, if any. */
    memberHints(member: Node): DocHints | undefined;
}

/**
 * Slots inside a DSL argument: an element of a poly array, a tuple position or
 * a member of an option object, however deep, read from the DSL lib's types.
 */
export class LibSlots {
    constructor(
        private readonly lib: LibDeclarations,
        private readonly reader: SlotReader,
    ) {}

    /** The slot at `path` in a `type` value; null when it takes no signal. */
    slot(type: TypeNode | 'signal', path: readonly SlotStep[]): ApiSlot | null {
        if (path.length === 0) {
            return type === 'signal' || this.reader.isSignal(type) ? {} : null;
        }
        if (type === 'signal') {
            return null;
        }
        const [step, ...rest] = path;
        for (const child of this.children(type, step)) {
            const found = this.slot(child.type, rest);
            if (found) {
                return found.hints || !child.hints
                    ? found
                    : { hints: child.hints };
            }
        }
        return null;
    }

    /** The parts of a `type` value that `step` reaches. */
    private children(type: TypeNode, step: SlotStep): SlotChild[] {
        return typeParts(type).flatMap((part) => {
            if (isTypeReferenceNode(part)) {
                return this.referenceChildren(part, step);
            }
            if ('member' in step) {
                return isTypeLiteralNode(part)
                    ? this.memberChildren(part.members, step.member)
                    : [];
            }
            if (isArrayTypeNode(part)) {
                return [{ type: part.elementType }];
            }
            const el = isTupleTypeNode(part) && part.elements[step.element];
            if (!el) {
                return [];
            }
            const inner = isNamedTupleMember(el) ? el.type : el;
            return [{ type: isOptionalTypeNode(inner) ? inner.type : inner }];
        });
    }

    private referenceChildren(
        { typeArguments, typeName }: TypeReferenceNode,
        step: SlotStep,
    ): SlotChild[] {
        const name = entityText(typeName);
        const arg = typeArguments?.[0];
        // Every element of a `Poly` or `LaneSum` also accepts a collection.
        if (name === 'Poly' || name === 'LaneSum') {
            return 'element' in step ? [{ type: 'signal' }] : [];
        }
        if (name === 'OrArray' && arg) {
            return 'element' in step ? [{ type: arg }] : [];
        }
        const alias = this.lib.aliases.get(name);
        if (alias) {
            return this.children(alias, step);
        }
        return 'element' in step
            ? []
            : declarationsOf(this.lib, name).flatMap(({ members }) =>
                  this.memberChildren(members, step.member),
              );
    }

    private memberChildren(
        list: NodeArray<TypeElement>,
        key: string,
    ): SlotChild[] {
        return list.flatMap((m) =>
            isPropertySignatureDeclaration(m) && memberName(m.name) === key
                ? [{ hints: this.reader.memberHints(m), type: m.type }]
                : [],
        );
    }
}
