import {
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    isValueBindingReference,
    type Program,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { DIAGNOSTIC_CODES } from './diagnostics';
import { keyName, memberName } from './nodeQueries';
import { buildScopes } from './scope';
import { isSameSpan } from './spans';
import { labelParts } from './trackLabels';
import type { ValidationResult } from './validator';
import { nodesAt, walkAst } from './walk';

/** The elements of a list literal, or the members of an object literal. */
function partsOf(node: ShorelineNode): readonly (ShorelineNode | null)[] {
    return node.type === 'ArrayExpression'
        ? node.elements
        : node.type === 'ObjectExpression'
          ? node.properties
          : [];
}

/**
 * The names of tracks that are globals' names already. Which of the two a use
 * of one means is not known, so no type error about it is either.
 */
export class TakenNames {
    private readonly names: ReadonlySet<string>;

    constructor(
        names: readonly string[],
        private readonly program: Program,
    ) {
        this.names = new Set(names);
    }

    /** Whether an error on `span` is about a use of one. */
    isUsedAt(span: SourceSpan): boolean {
        if (this.names.size === 0) {
            return false;
        }
        const path = nodesAt(this.program, span.start);
        return path.some((node, i) => {
            const parent = path[i - 1];
            // A variable's name runs to the end of its type.
            return parent?.type === 'VariableDeclarator' && node === parent.id
                ? node.start === span.start && this.isUse(parent.init)
                : isSameSpan(node, span) &&
                      (this.isUse(node) ||
                          this.isFromUse(node, parent) ||
                          this.isTakenApart(path.slice(0, i + 1)));
        });
    }

    /**
     * Whether `node` is a use, is read off one, spreads one, or is a `const`
     * holding one.
     */
    private isUse(node: unknown, followed = new Set<unknown>()): boolean {
        if (!isNode(node) || followed.has(node)) {
            return false;
        }
        followed.add(node);
        switch (node.type) {
            case 'MemberExpression': {
                const written = this.writtenMember(node, new Set());
                return this.isUse(written ?? node.object, followed);
            }
            case 'SpreadElement':
                return this.isUse(node.argument, followed);
            case 'ArrayExpression':
            case 'ObjectExpression':
                return partsOf(node).some(
                    (part) =>
                        part?.type === 'SpreadElement' &&
                        this.isUse(part, followed),
                );
        }
        if (!isIdentifier(node) && !isValueBindingReference(node)) {
            return false;
        }
        const binding = buildScopes(this.program).resolve(node);
        return binding?.kind === 'track'
            ? this.names.has(node.name)
            : this.isUse(binding?.init, followed);
    }

    /**
     * The value that the patch writes for the member `node` reads off a list
     * or object, where no spread after it can give that member instead.
     */
    private writtenMember(
        node: ShorelineNode,
        seen: Set<ShorelineNode>,
    ): ShorelineNode | null {
        const name = memberName(node);
        const holder =
            node.type === 'MemberExpression' &&
            this.literalOf(node.object, seen);
        if (name === null || !holder) {
            return null;
        }
        const parts = partsOf(holder);
        if (holder.type === 'ArrayExpression') {
            const firstSpread = parts.findIndex(
                (part) => part?.type === 'SpreadElement',
            );
            const index = Number(name);
            return Number.isInteger(index) &&
                (firstSpread < 0 || index < firstSpread)
                ? (parts[index] ?? null)
                : null;
        }
        const last = parts.findLast(
            (part) =>
                part?.type === 'SpreadElement' ||
                (part?.type === 'Property' &&
                    keyName(part.key, part.computed) === name),
        );
        return last?.type === 'Property' ? last.value : null;
    }

    /** The list or object literal that `node` is or holds, if it is sure. */
    private literalOf(
        node: unknown,
        seen: Set<ShorelineNode>,
    ): ShorelineNode | null {
        if (!isNode(node) || seen.has(node)) {
            return null;
        }
        seen.add(node);
        if (
            node.type === 'ArrayExpression' ||
            node.type === 'ObjectExpression'
        ) {
            return node;
        }
        if (node.type === 'MemberExpression') {
            return this.literalOf(this.writtenMember(node, seen), seen);
        }
        const binding =
            (isIdentifier(node) || isValueBindingReference(node)) &&
            buildScopes(this.program).resolve(node);
        return binding ? this.literalOf(binding.init, seen) : null;
    }

    /** Whether the last of `path` is a key of a pattern that takes a use apart. */
    private isTakenApart(path: readonly ShorelineNode[]): boolean {
        const [declarator, pattern, property, key] = path.slice(-4);
        return (
            path.length >= 4 &&
            declarator.type === 'VariableDeclarator' &&
            pattern === declarator.id &&
            pattern.type === 'ObjectPattern' &&
            property.type === 'Property' &&
            isSameSpan(key, property.key) &&
            this.isUse(declarator.init)
        );
    }

    /** Whether `node` is a part of a use, or is what one is given to. */
    private isFromUse(
        node: ShorelineNode,
        parent: ShorelineNode | undefined,
    ): boolean {
        switch (parent?.type) {
            case 'MemberExpression':
                return (
                    node === parent.property &&
                    !parent.computed &&
                    this.isUse(parent)
                );
            case 'Property':
                return node === parent.key && this.isUse(parent.value);
        }
        return (
            node.type === 'BinaryExpression' &&
            (this.isUse(node.left) || this.isUse(node.right))
        );
    }
}

/** The names that labels and `:=` with errors of their own would declare. */
export function refusedNames(
    program: Program,
    {
        bindings,
        validValueBindings = [],
    }: Pick<ValidationResult, 'bindings'> &
        Partial<Pick<ValidationResult, 'validValueBindings'>>,
    errors: readonly ShorelineDiagnostic[],
): Set<string> {
    const names = new Set<string>();
    const refusals: ReadonlySet<unknown> = new Set([
        DIAGNOSTIC_CODES.INLINE_BINDING,
        DIAGNOSTIC_CODES.TRACK_LABEL,
        DIAGNOSTIC_CODES.WHOLE_BINDING,
    ]);
    if (!errors.some(({ code }) => refusals.has(code))) {
        return names;
    }
    const bound = new Set<ShorelineNode>(bindings.map(({ node }) => node));
    const validValues = new Set<ShorelineNode>(validValueBindings);
    walkAst(program, (node) => {
        if (
            isInlineBindingExpression(node) &&
            !bound.has(node) &&
            isIdentifier(node.id)
        ) {
            names.add(node.id.name);
        } else if (
            node.type === 'ValueBindingStatement' &&
            !validValues.has(node)
        ) {
            names.add(node.label.raw);
        } else if (
            node.type === 'LabeledStatement' &&
            isIdentifier(node.label)
        ) {
            names.add(labelParts(node.label.name).name);
        }
    });
    return names;
}
