import {
    isIdentifier,
    isInlineBindingExpression,
    isValueBindingReference,
    type ShorelineNode,
} from '../ast';
import { isRewritableLiteral } from '../astLiterals';
import { unwrapAssertions } from '../nodeQueries';
import type { Binding, ScopeIndex } from '../scope';

/** String, number, template, array and object literals. */
function isLiteral(node: ShorelineNode): boolean {
    return (
        isRewritableLiteral(node) ||
        node.type === 'TemplateLiteral' ||
        node.type === 'ArrayExpression' ||
        node.type === 'ObjectExpression'
    );
}

export interface ReadLiteral {
    literal: ShorelineNode;
    /** Whether the literal is the value of a name. */
    named: boolean;
    /** That name, when it is declared where the patch can use it. */
    binding: Binding | null;
}

/**
 * The literal written at `node`, or the one held by the name it reads or
 * declares with `:=`. A name holding another name gives none.
 */
export function readLiteral(
    node: ShorelineNode,
    scopes: ScopeIndex,
): ReadLiteral | null {
    const value = unwrapAssertions(node);
    const inline = isInlineBindingExpression(value) ? value : null;
    const name = inline ? inline.id : value;
    const binding =
        isIdentifier(name) || isValueBindingReference(name)
            ? scopes.resolve(name)
            : null;
    const named =
        inline !== null ||
        isIdentifier(value) ||
        isValueBindingReference(value);
    const held = inline ? inline.right : binding?.init;
    const literal = named ? held && unwrapAssertions(held) : value;
    return literal && isLiteral(literal) ? { binding, literal, named } : null;
}
