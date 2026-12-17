import { outerRange, type ShorelineNode, type SourceSpan } from '../ast';
import { trimmed } from '../edits/sourceText';
import {
    followsOptionalLink,
    isListed,
    isTypeNode,
    listedStatements,
} from '../nodeQueries';
import type { ParseResult } from '../parser';
import { buildScopes, type ScopeIndex } from '../scope';
import { isWritten } from '../scopeNames';
import { isSameSpan, overlaps } from '../spans';
import { nodesAround, type AncestorStep, type PlacedNode } from '../walk';

/** Statements that follow each other, all in one list. */
export interface StatementRange extends SourceSpan {
    statements: readonly ShorelineNode[];
    list: ShorelineNode;
    path: readonly AncestorStep[];
}

const EXTRACTABLE_TYPES = new Set([
    'ArrayExpression',
    'ArrowFunctionExpression',
    'AssignmentExpression',
    'AwaitExpression',
    'BinaryExpression',
    'BlockExpression',
    'CallExpression',
    'ChainExpression',
    'ClassExpression',
    'ConditionalExpression',
    'FunctionExpression',
    'Literal',
    'LogicalExpression',
    'MemberExpression',
    'NewExpression',
    'ObjectExpression',
    'SequenceExpression',
    'TaggedTemplateExpression',
    'TemplateLiteral',
    'TSAsExpression',
    'TSNonNullExpression',
    'TSSatisfiesExpression',
    'TSTypeAssertion',
    'UnaryExpression',
    'UpdateExpression',
    'YieldExpression',
]);

function chainAround(root: ShorelineNode, span: SourceSpan): PlacedNode[] {
    return nodesAround(root, span, { parens: true });
}

/** Whether what is at the end of `path` is part of a type or of an enum. */
function isInType(path: readonly AncestorStep[]): boolean {
    return path.some(
        ({ node }) => isTypeNode(node) || node.type.startsWith('TSEnum'),
    );
}

/** Whether a name can stand where `node` is and mean the same. */
function isPlainValue({ node, path }: PlacedNode, scopes: ScopeIndex): boolean {
    const parent = path.at(-1);
    if (
        !parent ||
        !EXTRACTABLE_TYPES.has(node.type) ||
        followsOptionalLink(node) ||
        isWritten(node, scopes) ||
        isInType(path)
    ) {
        return false;
    }
    switch (parent.childKey) {
        case 'callee':
        case 'id':
        case 'quasi':
        case 'source':
        case 'tag':
            return false;
        case 'key':
            return 'computed' in parent.node && parent.node.computed;
        default:
            return (
                !(
                    parent.node.type === 'ExpressionStatement' &&
                    parent.node.directive !== undefined
                ) &&
                // `super(...)`, and the members of `super`, need their class.
                !('callee' in node && node.callee.type === 'Super') &&
                !('object' in node && node.object.type === 'Super')
            );
    }
}

/** The value a statement is made of, when extracting it extracts that value. */
function valueOfStatement(statement: ShorelineNode): ShorelineNode | null {
    if (statement.type === 'ExpressionStatement') {
        return statement.expression;
    }
    return statement.type === 'VariableDeclaration' &&
        statement.declarations.length === 1
        ? statement.declarations[0].init
        : null;
}

/** The value that is selected, with or without parentheses around it. */
function selectedValue(
    { program, source }: ParseResult,
    selected: SourceSpan,
): PlacedNode | null {
    for (let span = selected; span.start < span.end;) {
        const chain = chainAround(program, span);
        const found = chain.find(
            ({ node }) =>
                EXTRACTABLE_TYPES.has(node.type) &&
                (isSameSpan(node, span) || isSameSpan(outerRange(node), span)),
        );
        if (found) {
            return isPlainValue(found, buildScopes(program)) ? found : null;
        }
        const inner = source.slice(span.start, span.end);
        if (!/^\([\s\S]*\)$/.test(inner)) {
            return null;
        }
        span = trimmed(source, [], {
            end: span.end - 1,
            start: span.start + 1,
        });
    }
    return null;
}

/**
 * The values that can be extracted at `selection`, the best first: the value
 * that is selected, or those around a cursor in its statement, innermost first.
 */
export function valuesAt(
    parsed: ParseResult,
    selection: SourceSpan,
): PlacedNode[] {
    const { comments, program, source } = parsed;
    if (selection.start === selection.end) {
        const chain = chainAround(program, selection);
        const statement = chain.findLastIndex(
            ({ node, path }) =>
                /Statement$|Declaration$|^(ClassBody|StaticBlock|SwitchCase)$/.test(
                    node.type,
                ) ||
                (path.length > 0 && isListed(path[path.length - 1])),
        );
        return chain
            .slice(statement + 1)
            .reverse()
            .filter((value) => isPlainValue(value, buildScopes(program)));
    }
    const span = trimmed(source, comments, selection);
    const value = selectedValue(parsed, span);
    if (value) {
        return [value];
    }
    const range = statementsAt(parsed, selection);
    const only = range?.statements.length === 1 ? range.statements[0] : null;
    const inner = only && valueOfStatement(only);
    const placed = inner && selectedValue(parsed, outerRange(inner));
    return placed ? [placed] : [];
}

/** The statements that are selected, and the comments selected with them. */
export function statementsAt(
    { comments, program, source }: ParseResult,
    selection: SourceSpan,
): StatementRange | null {
    const span = trimmed(source, comments, selection);
    if (span.start === span.end) {
        return null;
    }
    const chain = chainAround(program, span);
    for (const { node, path } of chain.reverse()) {
        const statements = (listedStatements(node) ?? []).filter((one) =>
            overlaps(one, span),
        );
        const last = statements.at(-1);
        if (
            last &&
            statements[0].start === span.start &&
            /^;?$/.test(source.slice(span.end, last.end))
        ) {
            const outer = trimmed(source, [], selection);
            return {
                end: Math.max(outer.end, last.end),
                list: node,
                path,
                start: outer.start,
                statements,
            };
        }
    }
    return null;
}
