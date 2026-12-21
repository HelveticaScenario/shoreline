import {
    isIdentifier,
    outerRange,
    type Expression,
    type ObjectExpression,
    type Property,
    type ShorelineNode,
    type Statement,
} from '../ast';
import { isPatternTag, stringLiteral } from '../astLiterals';
import { openNode } from '../nodeBase';
import { unwrapAssertions, VALUE_WRAPPERS } from '../nodeQueries';
import { canonical } from '../sameProgram';
import { formatFacetLabel } from './ids';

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

/**
 * Locates the opening `(` of a `CallExpression`'s argument list, skipping any
 * generic `typeArguments`, optional-call `?.`, whitespace, and comments.
 */
export function callArgsOpenParen(
    source: string,
    call: ShorelineNode & {
        type: 'CallExpression';
        callee: ShorelineNode;
        typeArguments?: ShorelineNode | null;
    },
): number {
    const afterHead = call.typeArguments?.end ?? outerRange(call.callee).end;
    let i = skipTrivia(source, afterHead, call.end);
    if (source[i] === '?' && source[i + 1] === '.') {
        i = skipTrivia(source, i + 2, call.end);
    }
    return i < call.end && source[i] === '(' ? i : -1;
}

export function isSimpleObject(
    node: ShorelineNode,
): node is ObjectExpression & { properties: Property[] } {
    if (node.type !== 'ObjectExpression') {
        return false;
    }
    const seen = new Set<string>();
    for (const prop of node.properties) {
        if (
            prop.type !== 'Property' ||
            prop.computed ||
            prop.method ||
            prop.kind !== 'init'
        ) {
            return false;
        }
        const key = propertyKeyName(prop);
        if (!key || seen.has(key)) {
            return false;
        }
        seen.add(key);
    }
    return true;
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

export function isSimpleArray(node: ShorelineNode): node is ShorelineNode & {
    type: 'ArrayExpression';
    elements: (ShorelineNode | null)[];
} {
    if (node.type !== 'ArrayExpression') {
        return false;
    }
    const arr = node as ShorelineNode & {
        type: 'ArrayExpression';
        elements: (ShorelineNode | null)[];
    };
    return arr.elements.every(
        (el) => el !== null && el.type !== 'SpreadElement',
    );
}

export function hasSpreadArg(args: readonly ShorelineNode[]): boolean {
    return args.some((a) => a.type === 'SpreadElement');
}

/** Controls whose second argument is the value their label names. */
const VALUED_CONTROLS: ReadonlySet<string> = new Set(['slider', 'toggleBtn']);

/** The label of an argument's facet: a control's own label for its value. */
export function labelForArgNode(
    callName: string,
    callArgs: readonly ShorelineNode[],
    argIndex: number,
    argNode: ShorelineNode,
    fallbackKey: string,
): string {
    const unwrapped = unwrapAssertions(argNode);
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
    return formatFacetLabel(fallbackKey);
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
        return { cExpr: cStmt.expression, lExpr: lStmt.expression };
    }
    return null;
}
