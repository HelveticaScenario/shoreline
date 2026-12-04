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
                      (this.isUse(node) || this.isFromUse(node, parent));
        });
    }

    /** Whether `node` is a use, or is read off one. */
    private isUse(node: unknown): boolean {
        if (!isNode(node)) {
            return false;
        }
        if (node.type === 'MemberExpression') {
            return this.isUse(node.object);
        }
        return (
            isIdentifier(node) &&
            this.names.has(node.name) &&
            buildScopes(this.program).resolve(node)?.kind === 'track'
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
