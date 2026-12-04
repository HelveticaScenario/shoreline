import {
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    type Program,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { DIAGNOSTIC_CODES } from './diagnostics';
import { buildScopes } from './scope';
import { isSameSpan } from './spans';
import { labelParts } from './trackLabels';
import type { ValidationResult } from './validator';
import { nodesAt, walkAst } from './walk';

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
            case 'MemberExpression':
                return this.isUse(node.object, followed);
            case 'SpreadElement':
                return this.isUse(node.argument, followed);
            case 'ArrayExpression':
            case 'ObjectExpression': {
                const parts =
                    node.type === 'ArrayExpression'
                        ? node.elements
                        : node.properties;
                return parts.some(
                    (part) =>
                        part?.type === 'SpreadElement' &&
                        this.isUse(part, followed),
                );
            }
        }
        if (!isIdentifier(node)) {
            return false;
        }
        const binding = buildScopes(this.program).resolve(node);
        return binding?.kind === 'track'
            ? this.names.has(node.name)
            : this.isUse(binding?.init, followed);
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
    { bindings }: Pick<ValidationResult, 'bindings'>,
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
    walkAst(program, (node) => {
        if (
            isInlineBindingExpression(node) &&
            !bound.has(node) &&
            isIdentifier(node.id)
        ) {
            names.add(node.id.name);
        } else if (
            node.type === 'LabeledStatement' &&
            isIdentifier(node.label)
        ) {
            names.add(labelParts(node.label.name).name);
        }
    });
    return names;
}
