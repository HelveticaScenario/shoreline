import {
    isIdentifier,
    isNode,
    isValueBindingReference,
    isValueBindingStatement,
    outerRange,
    type Identifier,
    type ShorelineNode,
    type ValueBindingReference,
    type ValueBindingStatement,
} from '../ast';
import { withoutComments } from '../edits/sourceText';
import { isTypeNode } from '../nodeQueries';
import type { ParseResult } from '../parser';
import { buildScopes, isInList, type ScopeIndex } from '../scope';
import { isWritten } from '../scopeNames';
import { containsSpan } from '../spans';
import { walkAst } from '../walk';
import type { InlineTarget } from './meaning';

/** Whether `use` reads a value, as no type or export does. */
function isValueRead(
    use: Identifier | ValueBindingReference,
    scopes: ScopeIndex,
): boolean {
    const parent = scopes.parentOf(use);
    return (
        !!parent &&
        !isWritten(use, scopes) &&
        parent.type !== 'ExportSpecifier' &&
        parent.type !== 'InlineBindingExpression' &&
        !isTypeNode(parent)
    );
}

/** The variable or `.sl2` `~name:` binding `ident` names, when it has one value. */
export function inlineTarget(
    { program, source: text }: ParseResult,
    ident: Identifier | ValueBindingReference | ValueBindingStatement,
): InlineTarget | null {
    const scopes = buildScopes(program);
    const binding = isValueBindingStatement(ident)
        ? (scopes.root.bindings.get(ident.label.raw) ?? null)
        : scopes.resolve(ident);
    if (!binding) {
        return null;
    }
    const name = binding.node;
    const parent = scopes.parentOf(name);
    if (isValueBindingStatement(parent)) {
        const value = parent.body;
        const uses = scopes.references(binding);
        return uses.every(
            (use) =>
                isValueRead(use, scopes) &&
                (isValueBindingReference(use)
                    ? text.startsWith(`~${use.name}`, use.start)
                    : text.startsWith(use.name, use.start)),
        )
            ? { declarator: parent, name, statement: parent, uses, value }
            : null;
    }
    const declarator = parent;
    const statement = declarator && scopes.parentOf(declarator);
    if (
        declarator?.type !== 'VariableDeclarator' ||
        declarator.id !== name ||
        !isNode(declarator.init) ||
        statement?.type !== 'VariableDeclaration' ||
        !['const', 'let', 'var'].includes(statement.kind) ||
        !isInList(statement, scopes)
    ) {
        return null;
    }
    const value = declarator.init;
    const outer = outerRange(value);
    // The tree has no node for some of the text around a value.
    const around = [
        text.slice(name.end, outer.start),
        text.slice(outer.end, declarator.end),
    ].map((part) => withoutComments(part).trim());
    const uses = scopes.references(binding);
    return around[0] === '=' &&
        (around[1] === '' || /^\)+$/.test(around[1])) &&
        uses.every(
            (use) =>
                isValueRead(use, scopes) &&
                text.startsWith(use.name, use.start),
        )
        ? { declarator, name, statement, uses, value }
        : null;
}

/** The names in `value` that code outside it gives their meaning. */
export function freeNames(value: ShorelineNode, scopes: ScopeIndex): string[] {
    const names = new Set<string>();
    walkAst(value, (node) => {
        if (isIdentifier(node) && scopes.meaningOf(node) !== null) {
            const binding = scopes.resolve(node);
            if (!binding || !containsSpan(value, binding.node)) {
                names.add(node.name);
            }
        }
    });
    return [...names];
}
