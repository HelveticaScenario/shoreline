/**
 * Locates DSL control calls (`$slider`, `$btn`, `$toggleBtn`, `$cGroup`) and
 * resolves the statically known control group path each belongs to.
 */
import {
    forEachChildNode,
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    propertyName,
    stringLiteral,
    unwrapExpression,
    type Program,
    type ShorelineNode,
} from '@shoreline/lang';

export type ControlKind = '$slider' | '$btn' | '$toggleBtn' | '$cGroup';

export const GROUP_ARG_INDEX = {
    $btn: 1,
    $slider: 4,
    $toggleBtn: 2,
} as const;

const KINDS = new Set<string>(['$slider', '$btn', '$toggleBtn', '$cGroup']);

export interface ControlCall {
    kind: ControlKind;
    call: ShorelineNode;
    /** The callee name node (`$slider`, …) */
    name: ShorelineNode;
    /** Path of the group the control belongs to: [] when it has none */
    group: string[];
}

type Scope = Map<string, string[] | null>;

function lookup(scopes: Scope[], name: string): string[] | null {
    for (let i = scopes.length - 1; i >= 0; i--) {
        const bound = scopes[i].get(name);
        if (bound !== undefined) {
            return bound;
        }
    }
    return null;
}

function kindOf(call: ShorelineNode): ControlKind | null {
    if (call.type !== 'CallExpression' || !isIdentifier(call.callee)) {
        return null;
    }
    return KINDS.has(call.callee.name)
        ? (call.callee.name as ControlKind)
        : null;
}

function groupProperty(obj: ShorelineNode): ShorelineNode | undefined {
    const props = Array.isArray(obj.properties) ? obj.properties : [];
    return props.find(
        (p): p is ShorelineNode =>
            isNode(p) && p.type === 'Property' && propertyName(p) === 'group',
    );
}

function groupOfCall(
    call: ShorelineNode,
    kind: ControlKind,
    scopes: Scope[],
): string[] | null {
    const args = Array.isArray(call.arguments)
        ? (call.arguments as ShorelineNode[])
        : [];
    if (kind !== '$cGroup') {
        const arg = args[GROUP_ARG_INDEX[kind]];
        return arg && isNode(arg) ? groupPathOf(arg, scopes) : [];
    }
    const params = args[1];
    if (!params) {
        return [];
    }
    if (!isNode(params) || params.type !== 'ObjectExpression') {
        return null;
    }
    const props = Array.isArray(params.properties) ? params.properties : [];
    const readable = props.every(
        (p) =>
            isNode(p) &&
            p.type === 'Property' &&
            p.kind === 'init' &&
            !p.method &&
            propertyName(p) !== null,
    );
    if (!readable) {
        return null;
    }
    const prop = groupProperty(params);
    if (!prop || !isNode(prop.value)) {
        return [];
    }
    return groupPathOf(prop.value, scopes);
}

function groupPathOf(expr: ShorelineNode, scopes: Scope[]): string[] | null {
    const node = unwrapExpression(expr);
    if (isIdentifier(node)) {
        return lookup(scopes, node.name);
    }
    if (node.type !== 'CallExpression' || kindOf(node) !== '$cGroup') {
        return null;
    }
    const args = Array.isArray(node.arguments)
        ? (node.arguments as ShorelineNode[])
        : [];
    const label = args[0] ? stringLiteral(args[0], true) : null;
    if (label === null) {
        return null;
    }
    const parent = groupOfCall(node, '$cGroup', scopes);
    return parent ? [...parent, label] : null;
}

function boundNames(pattern: ShorelineNode): string[] {
    if (isIdentifier(pattern)) {
        return [pattern.name];
    }
    if (pattern.type === 'AssignmentPattern' && isNode(pattern.left)) {
        return boundNames(pattern.left);
    }
    if (pattern.type === 'RestElement' && isNode(pattern.argument)) {
        return boundNames(pattern.argument);
    }
    if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
        return pattern.elements.flatMap((el) =>
            isNode(el) ? boundNames(el) : [],
        );
    }
    if (pattern.type === 'ObjectPattern' && Array.isArray(pattern.properties)) {
        return pattern.properties.flatMap((p) => {
            if (!isNode(p)) {
                return [];
            }
            if (p.type === 'RestElement' && isNode(p.argument)) {
                return boundNames(p.argument);
            }
            if (p.type === 'Property' && isNode(p.value)) {
                return boundNames(p.value);
            }
            return [];
        });
    }
    return [];
}

const SCOPE_TYPES = new Set([
    'Program',
    'BlockStatement',
    'SwitchStatement',
    'CatchClause',
    'ForStatement',
    'ForInStatement',
    'ForOfStatement',
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
]);

function declareScope(node: ShorelineNode, scopes: Scope[]): Scope {
    const scope: Scope = new Map();
    scopes.push(scope);

    if (
        (node.type === 'FunctionDeclaration' ||
            node.type === 'FunctionExpression' ||
            node.type === 'ArrowFunctionExpression') &&
        Array.isArray(node.params)
    ) {
        for (const p of node.params) {
            if (isNode(p)) {
                for (const name of boundNames(p)) {
                    scope.set(name, null);
                }
            }
        }
    }

    if (
        (node.type === 'ForStatement' ||
            node.type === 'ForInStatement' ||
            node.type === 'ForOfStatement') &&
        isNode(node.init ?? node.left)
    ) {
        const init = (node.init ?? node.left) as ShorelineNode;
        if (
            init.type === 'VariableDeclaration' &&
            Array.isArray(init.declarations)
        ) {
            for (const decl of init.declarations) {
                if (isNode(decl) && isNode(decl.id)) {
                    for (const name of boundNames(decl.id)) {
                        scope.set(name, null);
                    }
                }
            }
        }
    }

    if (node.type === 'CatchClause' && isNode(node.param)) {
        for (const name of boundNames(node.param)) {
            scope.set(name, null);
        }
    }

    let statements: ShorelineNode[] = [];
    if (
        (node.type === 'Program' || node.type === 'BlockStatement') &&
        Array.isArray(node.body)
    ) {
        statements = node.body as ShorelineNode[];
    } else if (node.type === 'SwitchStatement' && Array.isArray(node.cases)) {
        statements = (node.cases as ShorelineNode[]).flatMap((c) =>
            Array.isArray(c.consequent)
                ? (c.consequent as ShorelineNode[])
                : [],
        );
    }

    for (const stmt of statements) {
        if (
            stmt.type === 'VariableDeclaration' &&
            Array.isArray(stmt.declarations)
        ) {
            const isConst = stmt.kind === 'const';
            for (const decl of stmt.declarations) {
                if (!isNode(decl) || !isNode(decl.id)) {
                    continue;
                }
                if (isConst && isIdentifier(decl.id) && isNode(decl.init)) {
                    scope.set(decl.id.name, groupPathOf(decl.init, scopes));
                } else {
                    for (const name of boundNames(decl.id)) {
                        scope.set(name, null);
                    }
                }
            }
        } else if (
            (stmt.type === 'FunctionDeclaration' ||
                stmt.type === 'ClassDeclaration') &&
            isIdentifier(stmt.id)
        ) {
            scope.set(stmt.id.name, null);
        }
    }
    return scope;
}

const foundCache = new WeakMap<Program, readonly ControlCall[]>();

/**
 * Every control call in `program`, ordered by callee start offset.
 */
export function findControlCalls(program: Program): readonly ControlCall[] {
    const known = foundCache.get(program);
    if (known) {
        return known;
    }
    const calls: ControlCall[] = [];
    const scopes: Scope[] = [];

    const visit = (node: ShorelineNode): void => {
        const scoped = SCOPE_TYPES.has(node.type);
        if (scoped) {
            declareScope(node, scopes);
        }
        if (isInlineBindingExpression(node) && isIdentifier(node.id)) {
            const cur = scopes[scopes.length - 1];
            if (cur) {
                cur.set(node.id.name, groupPathOf(node.right, scopes));
            }
        }
        const kind = kindOf(node);
        if (kind && isNode(node.callee)) {
            const group = groupOfCall(node, kind, scopes);
            if (group) {
                calls.push({ call: node, group, kind, name: node.callee });
            }
        }
        forEachChildNode(node, visit);
        if (scoped) {
            scopes.pop();
        }
    };

    visit(program);
    calls.sort((a, b) => a.name.start - b.name.start);
    foundCache.set(program, calls);
    return calls;
}
