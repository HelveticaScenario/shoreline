import {
    isIdentifier,
    type Identifier,
    type ShorelineNode,
    type Statement,
} from '../ast';
import { LIST_CHANGES } from '../effects/methods';
import { dotMember, isFunction, unwrapAssertions } from '../nodeQueries';
import type { ScopeIndex } from '../scope';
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

/** The patch's top-level value bindings that a statement uses, by name. */
export interface StatementEffects {
    /** Every top-level binding it names. */
    readonly reads: ReadonlySet<string>;
    /** Top-level bindings it assigns, deletes from, or changes in place. */
    readonly writes: ReadonlySet<string>;
    /** Top-level bindings it calls by name (`bump()`). */
    readonly callees: ReadonlySet<string>;
}

/** The name of the top-level value binding `id` refers to, if it does. */
function rootBindingName(id: Identifier, scopes: ScopeIndex): string | null {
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

/**
 * What `statement` does with the patch's top-level bindings. A function it
 * assigns to one (`bump = () => ...`) runs only where it is called, so what
 * is inside does not count.
 */
export function statementEffects(
    statement: Statement,
    scopes: ScopeIndex,
): StatementEffects {
    const callees = new Set<string>();
    const reads = new Set<string>();
    const writes = new Set<string>();
    const add = (id: Identifier | null, into: Set<string>): void => {
        const name = id && rootBindingName(id, scopes);
        if (name) {
            into.add(name);
        }
    };
    const write = (id: Identifier | null): void => add(id, writes);

    walkAst(statement, (node) => {
        if (isIdentifier(node)) {
            const meaning = scopes.meaningOf(node);
            if (meaning !== null && meaning !== 'type') {
                add(node, reads);
            }
            return;
        }
        switch (node.type) {
            case 'AssignmentExpression': {
                writtenRoots(node.left).forEach(write);
                const left = unwrapAssertions(node.left);
                return !(
                    node.operator === '=' &&
                    isFunction(unwrapAssertions(node.right)) &&
                    isIdentifier(left) &&
                    rootBindingName(left, scopes)
                );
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
                const callee = unwrapAssertions(node.callee);
                if (isIdentifier(callee)) {
                    add(callee, callees);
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
                    OBJECT_MUTATING_GLOBALS.has(`${base.name}.${member.name}`)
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
    return { callees, reads, writes };
}
