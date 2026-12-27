import {
    isIdentifier,
    type Identifier,
    type ShorelineNode,
    type Statement,
} from '../ast';
import { KNOWN_GLOBALS, LIST_CHANGES } from '../effects/methods';
import { dotMember, isFunction, unwrapAssertions } from '../nodeQueries';
import type { ScopeIndex } from '../scope';
import { MISSING_NAME } from '../scopeNames';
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

/**
 * The top-level names that a statement uses. They count whether or not the
 * patch declares them, so that another statement never decides what this one's
 * are.
 */
export interface StatementEffects {
    /** Every name it uses, but for those of modules and known globals. */
    readonly reads: ReadonlySet<string>;
    /** What it assigns, deletes from, or changes in place. */
    readonly writes: ReadonlySet<string>;
    /** What it calls by name (`bump()`), but for modules and known globals. */
    readonly callees: ReadonlySet<string>;
}

/** Whether nothing inside the statement `id` is in declares what it names. */
function isTopLevelName(id: Identifier, scopes: ScopeIndex): boolean {
    const resolved = scopes.resolve(id);
    return resolved ? resolved.scope === scopes.root : id.name !== MISSING_NAME;
}

const isLibraryName = (name: string) =>
    name.startsWith('$') || KNOWN_GLOBALS.has(name);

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
 * What `statement` does with top-level names. A function it assigns to one
 * (`bump = () => ...`) runs only where it is called, so what is inside does
 * not count.
 */
export function statementEffects(
    statement: Statement,
    scopes: ScopeIndex,
): StatementEffects {
    const callees = new Set<string>();
    const reads = new Set<string>();
    const writes = new Set<string>();
    const use = (id: Identifier, into: Set<string>): void => {
        if (!isLibraryName(id.name) && isTopLevelName(id, scopes)) {
            into.add(id.name);
        }
    };
    const write = (id: Identifier | null): void => {
        if (id && isTopLevelName(id, scopes)) {
            writes.add(id.name);
        }
    };

    walkAst(statement, (node) => {
        if (isIdentifier(node)) {
            const meaning = scopes.meaningOf(node);
            if (meaning !== null && meaning !== 'type') {
                use(node, reads);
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
                    isTopLevelName(left, scopes)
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
                    use(callee, callees);
                    return;
                }
                const member = dotMember(callee);
                if (!member) {
                    return;
                }
                const base = rootObjectIdentifier(member.object);
                if (
                    base &&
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
