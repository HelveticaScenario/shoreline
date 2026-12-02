import {
    forEachChildNode,
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    isTrackStatement,
    type Expression,
    type Identifier,
    type Program,
    type ShorelineNode,
} from './ast';

interface BindingRecord {
    kind: 'const' | 'other';
    init: Expression | null;
}

type ScopeMap = Map<ShorelineNode, Map<string, BindingRecord>>;
const scopeCache = new WeakMap<
    Program,
    { scopes: ScopeMap; parents: WeakMap<ShorelineNode, ShorelineNode> }
>();

const BLOCK_SCOPE_NODES = new Set([
    'Program',
    'BlockStatement',
    'StaticBlock',
    'ClassExpression',
    'ForStatement',
    'ForInStatement',
    'ForOfStatement',
    'SwitchStatement',
    'CatchClause',
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
]);

function addPatternBindings(
    pattern: ShorelineNode,
    kind: 'const' | 'other',
    init: Expression | null,
    scope: Map<string, BindingRecord>,
): void {
    if (isIdentifier(pattern)) {
        scope.set(pattern.name, { init: kind === 'const' ? init : null, kind });
        return;
    }
    if (pattern.type === 'AssignmentPattern' && isNode(pattern.left)) {
        addPatternBindings(pattern.left, 'other', null, scope);
        return;
    }
    if (pattern.type === 'RestElement' && isNode(pattern.argument)) {
        addPatternBindings(pattern.argument, 'other', null, scope);
        return;
    }
    if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
        for (const el of pattern.elements) {
            if (isNode(el)) {
                addPatternBindings(el, 'other', null, scope);
            }
        }
        return;
    }
    if (pattern.type === 'ObjectPattern' && Array.isArray(pattern.properties)) {
        for (const prop of pattern.properties) {
            if (!isNode(prop)) {
                continue;
            }
            if (prop.type === 'RestElement' && isNode(prop.argument)) {
                addPatternBindings(prop.argument, 'other', null, scope);
            } else if (prop.type === 'Property' && isNode(prop.value)) {
                addPatternBindings(prop.value, 'other', null, scope);
            }
        }
    }
}

function buildScopeIndex(program: Program): {
    scopes: ScopeMap;
    parents: WeakMap<ShorelineNode, ShorelineNode>;
} {
    const cached = scopeCache.get(program);
    if (cached) {
        return cached;
    }
    const scopes: ScopeMap = new Map();
    const parents = new WeakMap<ShorelineNode, ShorelineNode>();

    const getScope = (owner: ShorelineNode): Map<string, BindingRecord> => {
        let s = scopes.get(owner);
        if (!s) {
            s = new Map();
            scopes.set(owner, s);
        }
        return s;
    };

    const scopeStack: ShorelineNode[] = [program];
    const fnStack: ShorelineNode[] = [program];

    const visit = (node: ShorelineNode, parent: ShorelineNode | null): void => {
        if (parent) {
            parents.set(node, parent);
        }
        const createsScope =
            node !== program && BLOCK_SCOPE_NODES.has(node.type);
        const createsFn =
            node.type === 'FunctionDeclaration' ||
            node.type === 'FunctionExpression' ||
            node.type === 'ArrowFunctionExpression' ||
            node.type === 'StaticBlock';

        const curScope = getScope(scopeStack[scopeStack.length - 1]);
        const curFnScope = getScope(fnStack[fnStack.length - 1]);

        if (
            node.type === 'VariableDeclaration' &&
            Array.isArray(node.declarations)
        ) {
            const target = node.kind === 'var' ? curFnScope : curScope;
            const kind = node.kind === 'const' ? 'const' : 'other';
            for (const decl of node.declarations) {
                if (isNode(decl) && isNode(decl.id)) {
                    const init = isNode(decl.init)
                        ? (decl.init as Expression)
                        : null;
                    addPatternBindings(decl.id, kind, init, target);
                }
            }
        } else if (
            (node.type === 'FunctionDeclaration' ||
                node.type === 'ClassDeclaration') &&
            isIdentifier(node.id)
        ) {
            curScope.set(node.id.name, { init: null, kind: 'other' });
        } else if (isTrackStatement(node)) {
            curScope.set(node.name.value, { init: null, kind: 'other' });
        } else if (isInlineBindingExpression(node) && isIdentifier(node.id)) {
            curScope.set(node.id.name, { init: node.right, kind: 'const' });
        }

        if (createsScope) {
            scopeStack.push(node);
            const inner = getScope(node);
            if (
                (node.type === 'FunctionExpression' ||
                    node.type === 'ClassExpression') &&
                isIdentifier(node.id)
            ) {
                inner.set(node.id.name, { init: null, kind: 'other' });
            }
            if (
                (node.type === 'FunctionDeclaration' ||
                    node.type === 'FunctionExpression' ||
                    node.type === 'ArrowFunctionExpression') &&
                Array.isArray(node.params)
            ) {
                for (const p of node.params) {
                    if (isNode(p)) {
                        addPatternBindings(p, 'other', null, inner);
                    }
                }
            } else if (node.type === 'CatchClause' && isNode(node.param)) {
                addPatternBindings(node.param, 'other', null, inner);
            }
        }
        if (createsFn) {
            fnStack.push(node);
        }

        forEachChildNode(node, (child) => {
            visit(child, node);
        });

        if (createsFn) {
            fnStack.pop();
        }
        if (createsScope) {
            scopeStack.pop();
        }
    };

    visit(program, null);
    const entry = { parents, scopes };
    scopeCache.set(program, entry);
    return entry;
}

/**
 * Resolves the lexical `const` (or inline `:=`) initializer of `ident` within `program`,
 * respecting block/function/parameter/catch shadowing.
 */
export function constInitializerOf(
    program: Program,
    ident: Identifier,
): Expression | null {
    const { scopes, parents } = buildScopeIndex(program);
    let cursor: ShorelineNode | undefined = parents.get(ident);
    while (cursor) {
        const scope = scopes.get(cursor);
        if (scope?.has(ident.name)) {
            const record = scope.get(ident.name)!;
            return record.kind === 'const' ? record.init : null;
        }
        cursor = parents.get(cursor);
    }
    return null;
}
