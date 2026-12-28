import type { ModuleSchema } from '@modular/core';
import type { ShorelineNode } from './ast';
import { isGlobal } from './effects/values';
import { dotMember, unwrapAssertions, type DotMember } from './nodeQueries';
import { oncePer } from './oncePer';
import type { ScopeIndex } from './scope';

interface ModuleNames {
    /** The name it has as a global, `$a.b.c`, or null for anything else. */
    direct: string | null;
    /**
     * Each name it could have as a method, and what it would be a method of,
     * shortest name first: `c` of `a.b` in `a.b.c`, then `b.c` of `a`.
     */
    methods: DotMember[];
    /** What the names are read from. */
    root: ShorelineNode;
}

/**
 * What the path of names that `callee` ends in is read from, and each method
 * it could be, shortest name first.
 */
export function namePath(
    callee: ShorelineNode,
): Pick<ModuleNames, 'methods' | 'root'> & { path: string } {
    const methods: DotMember[] = [];
    let root = unwrapAssertions(callee);
    let path = '';
    for (let member = dotMember(root); member; member = dotMember(root)) {
        path = path ? `${member.name}.${path}` : member.name;
        methods.push({ name: path, object: member.object });
        root = unwrapAssertions(member.object);
    }
    return { methods, path, root };
}

/** The names that `callee` could call a module by. */
export function moduleNames(
    callee: ShorelineNode,
    scopes: ScopeIndex,
): ModuleNames {
    const { methods, path, root } = namePath(callee);
    const global = isGlobal(root, scopes) ? root.name : null;
    const direct = global && path ? `${global}.${path}` : global;
    return { direct, methods, root };
}

/** Module schemas, by name. */
export const schemasByName = oncePer(
    (schemas: readonly ModuleSchema[]): ReadonlyMap<string, ModuleSchema> =>
        new Map(schemas.map((schema) => [schema.name, schema])),
);

/**
 * The module that `callee` names, of those `find` knows by name: `$lpf`, also
 * as the method `lpf` of a receiver. Of its method names, the longest wins.
 */
export function calledModule<T>(
    callee: ShorelineNode,
    scopes: ScopeIndex,
    find: (name: string, receiver?: ShorelineNode) => T | null | undefined,
): { module: T; name: string; receiver?: ShorelineNode } | null {
    const { direct, methods } = moduleNames(callee, scopes);
    const global = direct !== null && find(direct);
    if (direct !== null && global) {
        return { module: global, name: direct };
    }
    for (const { name, object: receiver } of methods.toReversed()) {
        const module = find(`$${name}`, receiver);
        if (module) {
            return { module, name: `$${name}`, receiver };
        }
    }
    return null;
}

/** The member that `call` calls as a method, `object.name(...)`. */
export function methodCall(call: ShorelineNode): DotMember | null {
    return 'callee' in call ? dotMember(unwrapAssertions(call.callee)) : null;
}
