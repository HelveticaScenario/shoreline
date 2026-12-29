import {
    isIdentifier,
    type Expression,
    type ObjectExpression,
    type Property,
    type ShorelineNode,
    type SourceSpan,
    type Statement,
} from '../ast';
import { isPatternTag, stringLiteral } from '../astLiterals';
import { openNode } from '../nodeBase';
import { unwrapAssertions, VALUE_WRAPPERS } from '../nodeQueries';
import { canonical } from '../sameProgram';

const fingerprints = new WeakMap<ShorelineNode, string | null>();

/** `node` without whitespace, comments and quote style, as text. */
export function canonicalFingerprint(node: ShorelineNode): string | null {
    let found = fingerprints.get(node);
    if (found === undefined) {
        try {
            found = JSON.stringify(canonical(openNode(node)));
        } catch {
            found = null;
        }
        fingerprints.set(node, found);
    }
    return found;
}

export function canonicalEqual(a: ShorelineNode, b: ShorelineNode): boolean {
    const fa = canonicalFingerprint(a);
    return fa !== null && fa === canonicalFingerprint(b);
}

/** `value`, canonical data of a node, without casts, types and option order. */
function meaning(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(meaning);
    }
    if (typeof value !== 'object' || value === null) {
        return value;
    }
    const node = value as Record<string, unknown>;
    if (VALUE_WRAPPERS.has(String(node.type)) && 'expression' in node) {
        return meaning(node.expression);
    }
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(node)) {
        if (key !== 'typeArguments') {
            out[key] = meaning(child);
        }
    }
    if (node.type === 'ObjectExpression' && Array.isArray(out.properties)) {
        out.properties = out.properties
            .map((property) => JSON.stringify(property))
            .sort();
    }
    return out;
}

/** Whether two expressions run alike: casts and option order aside. */
export function sameMeaning(a: ShorelineNode, b: ShorelineNode): boolean {
    if (canonicalEqual(a, b)) {
        return true;
    }
    const [ca, cb] = [canonicalFingerprint(a), canonicalFingerprint(b)];
    return (
        ca !== null &&
        cb !== null &&
        JSON.stringify(meaning(JSON.parse(ca))) ===
            JSON.stringify(meaning(JSON.parse(cb)))
    );
}

/**
 * Advances `offset` past whitespace, `// ...`, and `/* ... *\/` comments,
 * stopping at `limit` or the first non-trivia character.
 */
export function skipTrivia(
    source: string,
    offset: number,
    limit: number,
): number {
    let i = offset;
    while (i < limit) {
        const ch = source[i];
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            i += 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '/') {
            const nl = source.indexOf('\n', i + 2);
            i = nl === -1 ? limit : nl + 1;
            continue;
        }
        if (ch === '/' && source[i + 1] === '*') {
            const close = source.indexOf('*/', i + 2);
            i = close === -1 ? limit : close + 2;
            continue;
        }
        break;
    }
    return i;
}

/** Whether every entry of an object is a value with a name. */
export function hasNamedEntries(
    node: ShorelineNode,
): node is ObjectExpression & { properties: Property[] } {
    return (
        node.type === 'ObjectExpression' &&
        node.properties.every(
            (prop) =>
                prop.type === 'Property' &&
                !prop.method &&
                prop.kind === 'init' &&
                !!propertyKeyName(prop),
        )
    );
}

/** Whether every entry of an object is a value with a name of its own. */
export function isSimpleObject(
    node: ShorelineNode,
): node is ObjectExpression & { properties: Property[] } {
    return (
        hasNamedEntries(node) &&
        new Set(node.properties.map(propertyKeyName)).size ===
            node.properties.length
    );
}

export function propertyKeyName(prop: Property): string | null {
    if (prop.computed) {
        return null;
    }
    if (isIdentifier(prop.key)) {
        return prop.key.name;
    }
    const lit = stringLiteral(prop.key);
    return lit ?? null;
}

/** Entries in brackets, with null for each that is not there before its comma. */
export interface EntryList extends SourceSpan {
    readonly elements: readonly (ShorelineNode | null)[];
}

export type ListNode = ShorelineNode &
    EntryList & { readonly type: 'ArrayExpression' };

/** Whether `node` is a list whose entries can be told by where they are. */
export const isPlainList = (node: ShorelineNode): node is ListNode =>
    node.type === 'ArrayExpression' &&
    (node as ListNode).elements.every((el) => el?.type !== 'SpreadElement');

/** Whether `node` is such a list, with every entry there. */
export const isSimpleArray = (
    node: ShorelineNode,
): node is ListNode & { elements: ShorelineNode[] } =>
    isPlainList(node) && !node.elements.includes(null);

export function hasSpreadArg(args: readonly ShorelineNode[]): boolean {
    return args.some((a) => a.type === 'SpreadElement');
}

/** Controls whose second argument is the value their label names. */
const VALUED_CONTROLS: ReadonlySet<string> = new Set(['slider', 'toggleBtn']);

/**
 * The label of an argument that is there: a control's own label for its value,
 * and `fallback` for what has no better one.
 */
export function labelForArgNode(
    callName: string,
    callArgs: readonly ShorelineNode[],
    argIndex: number,
    fallback: string,
): string {
    const unwrapped = unwrapAssertions(callArgs[argIndex]);
    if (
        unwrapped.type === 'TaggedTemplateExpression' &&
        isPatternTag(unwrapped)
    ) {
        return 'pattern';
    }
    if (VALUED_CONTROLS.has(callName) && argIndex === 1) {
        const controlName = stringLiteral(unwrapAssertions(callArgs[0]));
        if (controlName) {
            return controlName;
        }
    }
    return fallback;
}

export function isBinaryExpression(
    node: ShorelineNode,
): node is ShorelineNode & {
    type: 'BinaryExpression';
    operator: string;
    left: ShorelineNode;
    right: ShorelineNode;
} {
    return node.type === 'BinaryExpression';
}

export function statementRootExpressions(
    cStmt: Statement,
    lStmt: Statement,
): { cExpr: Expression; lExpr: Expression } | null {
    if (cStmt.type !== lStmt.type) {
        return null;
    }
    if (
        cStmt.type === 'VariableDeclaration' &&
        lStmt.type === 'VariableDeclaration'
    ) {
        if (
            cStmt.kind !== lStmt.kind ||
            cStmt.declarations.length !== 1 ||
            lStmt.declarations.length !== 1
        ) {
            return null;
        }
        const cDecl = cStmt.declarations[0];
        const lDecl = lStmt.declarations[0];
        if (
            !cDecl.init ||
            !lDecl.init ||
            Boolean((cDecl as { definite?: boolean }).definite) !==
                Boolean((lDecl as { definite?: boolean }).definite) ||
            !canonicalEqual(cDecl.id, lDecl.id)
        ) {
            return null;
        }
        return { cExpr: cDecl.init, lExpr: lDecl.init };
    }
    if (
        cStmt.type === 'ExpressionStatement' &&
        lStmt.type === 'ExpressionStatement'
    ) {
        const cExpr = cStmt.expression;
        const lExpr = lStmt.expression;
        const isSameName =
            cExpr.type === 'AssignmentExpression' &&
            lExpr.type === 'AssignmentExpression' &&
            cExpr.operator === lExpr.operator &&
            canonicalEqual(cExpr.left, lExpr.left);
        return isSameName
            ? { cExpr: cExpr.right, lExpr: lExpr.right }
            : { cExpr, lExpr };
    }
    return null;
}
