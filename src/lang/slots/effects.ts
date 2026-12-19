import {
    isIdentifier,
    isTrackStatement,
    type Identifier,
    type ShorelineNode,
    type Statement,
} from '../ast';
import { LIST_CHANGES } from '../effects/methods';
import { dotMember, isFunction, unwrapAssertions } from '../nodeQueries';
import type { ScopeIndex } from '../scope';
import { topLevelConstBinding } from '../topLevelStatements';
import { walkAst } from '../walk';

/** Globals that write into their first argument. */
const OBJECT_MUTATING_GLOBALS: ReadonlySet<string> = new Set([
    'Object.assign',
    'Object.defineProperties',
    'Object.defineProperty',
    'Object.freeze',
    'Object.seal',
    'Object.setPrototypeOf',
    'Reflect.deleteProperty',
    'Reflect.set',
]);

/** What some code does with the patch's top-level value bindings, by name. */
export interface RegionEffects {
    /** Every top-level binding it names. */
    readonly reads: Set<string>;
    /** Top-level bindings it assigns, deletes from, or changes in place. */
    readonly writes: Set<string>;
    /** Top-level bindings it calls by name (`bump()`). */
    readonly callees: Set<string>;
    /** Top-level bindings it passes to a call. */
    readonly args: Set<string>;
    /** Whether it writes one of the function parameters it was given. */
    writesParam: boolean;
}

/** The name of the top-level value binding `id` refers to, if it does. */
export function rootBindingName(
    id: Identifier,
    scopes: ScopeIndex,
): string | null {
    const resolved = scopes.resolve(id);
    return resolved &&
        resolved.scope === scopes.root &&
        resolved.kind !== 'track' &&
        resolved.kind !== 'inline'
        ? resolved.name
        : null;
}

/** Root identifier at the base of a member chain (e.g. `cfg.a.b` -> `cfg`). */
function rootObjectIdentifier(node: ShorelineNode): Identifier | null {
    let cur: ShorelineNode = unwrapAssertions(node);
    while (cur.type === 'MemberExpression') {
        cur = unwrapAssertions(cur.object);
    }
    return isIdentifier(cur) ? cur : null;
}

/** The identifiers an assignment target writes, each at the root of its member chain. */
function writtenRoots(node: ShorelineNode | null | undefined): Identifier[] {
    if (!node) {
        return [];
    }
    const un = unwrapAssertions(node);
    if (isIdentifier(un)) {
        return [un];
    }
    if (un.type === 'MemberExpression') {
        const root = rootObjectIdentifier(un);
        return root ? [root] : [];
    }
    if (un.type === 'AssignmentPattern') {
        return writtenRoots(un.left);
    }
    if (un.type === 'RestElement') {
        return writtenRoots(un.argument);
    }
    if (un.type === 'ArrayPattern') {
        return un.elements.flatMap((el) => writtenRoots(el));
    }
    if (un.type === 'ObjectPattern') {
        return un.properties.flatMap((prop) =>
            prop.type === 'RestElement'
                ? writtenRoots(prop.argument)
                : prop.type === 'Property'
                  ? writtenRoots(prop.value)
                  : [],
        );
    }
    return [];
}

export function emptyEffects(): RegionEffects {
    return {
        args: new Set(),
        callees: new Set(),
        reads: new Set(),
        writes: new Set(),
        writesParam: false,
    };
}

/**
 * The effects of running `roots`. With `params`, writes to those parameter
 * names set `writesParam`. With `skipAssignedFunctions`, a function assigned
 * to a top-level binding (`bump = () => ...`) is not walked: it runs only
 * where it is called.
 */
export function regionEffects(
    roots: readonly ShorelineNode[],
    scopes: ScopeIndex,
    skipAssignedFunctions: boolean,
    params?: ReadonlySet<string>,
): RegionEffects {
    const effects = emptyEffects();
    const add = (id: Identifier | null, into: Set<string>): void => {
        const name = id && rootBindingName(id, scopes);
        if (name) {
            into.add(name);
        }
    };
    const write = (id: Identifier | null): void => {
        if (!id) {
            return;
        }
        if (params?.has(id.name) && scopes.resolve(id)?.scope !== scopes.root) {
            effects.writesParam = true;
        }
        add(id, effects.writes);
    };

    for (const root of roots) {
        walkAst(root, (node) => {
            if (isIdentifier(node)) {
                const meaning = scopes.meaningOf(node);
                if (meaning !== null && meaning !== 'type') {
                    add(node, effects.reads);
                }
                return;
            }
            switch (node.type) {
                case 'AssignmentExpression': {
                    writtenRoots(node.left).forEach(write);
                    const left = unwrapAssertions(node.left);
                    if (
                        skipAssignedFunctions &&
                        node.operator === '=' &&
                        isFunction(unwrapAssertions(node.right)) &&
                        isIdentifier(left) &&
                        rootBindingName(left, scopes)
                    ) {
                        add(left, effects.reads);
                        return false;
                    }
                    return;
                }
                case 'UpdateExpression':
                    write(rootObjectIdentifier(node.argument));
                    return;
                case 'UnaryExpression':
                    if (node.operator === 'delete') {
                        write(rootObjectIdentifier(node.argument));
                    }
                    return;
                case 'ForInStatement':
                case 'ForOfStatement':
                    if (node.left.type !== 'VariableDeclaration') {
                        writtenRoots(node.left).forEach(write);
                    }
                    return;
                case 'CallExpression':
                case 'NewExpression': {
                    for (const arg of node.arguments) {
                        add(rootObjectIdentifier(arg), effects.args);
                    }
                    const callee = unwrapAssertions(node.callee);
                    if (isIdentifier(callee)) {
                        add(callee, effects.callees);
                        return;
                    }
                    const member = dotMember(callee);
                    if (!member) {
                        return;
                    }
                    const base = rootObjectIdentifier(member.object);
                    if (
                        base &&
                        scopes.resolve(base) === null &&
                        OBJECT_MUTATING_GLOBALS.has(
                            `${base.name}.${member.name}`,
                        )
                    ) {
                        const target = node.arguments[0];
                        write(target ? rootObjectIdentifier(target) : null);
                    } else if (LIST_CHANGES.has(member.name)) {
                        write(base);
                    }
                    return;
                }
                default:
                    return;
            }
        });
    }
    return effects;
}

/**
 * The code of a top-level statement that runs where the statement is: a
 * track's body, a declaration's non-function initializers, or the whole
 * statement. A function it defines runs only where it is called.
 */
function runningParts(node: Statement): ShorelineNode[] {
    if (isTrackStatement(node)) {
        return [node.body];
    }
    if (isFunction(node)) {
        return [];
    }
    const constBinding = topLevelConstBinding(node);
    if (constBinding) {
        return isFunction(unwrapAssertions(constBinding.init))
            ? []
            : [constBinding.init];
    }
    if (node.type === 'VariableDeclaration') {
        return node.declarations.flatMap((decl) =>
            decl.init && !isFunction(unwrapAssertions(decl.init))
                ? [decl.init]
                : [],
        );
    }
    return [node];
}

/** The effects of the code a top-level statement runs where it is. */
export function statementEffects(
    node: Statement,
    scopes: ScopeIndex,
): RegionEffects {
    return regionEffects(runningParts(node), scopes, true);
}
