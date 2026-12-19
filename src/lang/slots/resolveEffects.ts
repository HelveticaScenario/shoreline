import { isIdentifier, type ShorelineNode, type Statement } from '../ast';
import { isFunction, unwrapAssertions } from '../nodeQueries';
import type { ScopeIndex } from '../scope';
import { patternNames } from '../scopeNames';
import { walkAst } from '../walk';
import {
    emptyEffects,
    regionEffects,
    rootBindingName,
    type RegionEffects,
} from './effects';

function paramNames(params: readonly ShorelineNode[]): Set<string> {
    return new Set(params.flatMap((p) => patternNames(p).map((id) => id.name)));
}

/**
 * The effects of each function the patch keeps in a top-level binding,
 * whether declared (`function f() {}`), initialized (`const f = () => {}`) or
 * assigned (`f = () => {}`), by binding name.
 */
function functionBodies(
    statements: readonly Statement[],
    scopes: ScopeIndex,
): Map<string, RegionEffects> {
    const bodies = new Map<string, RegionEffects>();
    const record = (name: string, fn: ShorelineNode): void => {
        const { body, params } = fn as {
            body?: ShorelineNode;
            params?: ShorelineNode[];
        };
        if (!body) {
            return;
        }
        const next = regionEffects(
            [body],
            scopes,
            false,
            paramNames(params ?? []),
        );
        const prev = bodies.get(name);
        bodies.set(name, prev ? mergeEffects(prev, next) : next);
    };
    for (const statement of statements) {
        walkAst(statement, (node) => {
            if (
                node.type === 'FunctionDeclaration' &&
                node.id &&
                isIdentifier(node.id) &&
                rootBindingName(node.id, scopes)
            ) {
                record(node.id.name, node);
            } else if (
                node.type === 'VariableDeclarator' &&
                isIdentifier(node.id) &&
                node.init &&
                isFunction(unwrapAssertions(node.init)) &&
                rootBindingName(node.id, scopes)
            ) {
                record(node.id.name, unwrapAssertions(node.init));
            } else if (
                node.type === 'AssignmentExpression' &&
                node.operator === '=' &&
                isFunction(unwrapAssertions(node.right))
            ) {
                const left = unwrapAssertions(node.left);
                const name = isIdentifier(left)
                    ? rootBindingName(left, scopes)
                    : null;
                if (name) {
                    record(name, unwrapAssertions(node.right));
                }
            }
        });
    }
    return bodies;
}

function mergeEffects(into: RegionEffects, from: RegionEffects): RegionEffects {
    from.reads.forEach((n) => into.reads.add(n));
    from.writes.forEach((n) => into.writes.add(n));
    from.callees.forEach((n) => into.callees.add(n));
    from.args.forEach((n) => into.args.add(n));
    into.writesParam ||= from.writesParam;
    return into;
}

/** Top-level statements with what each runs where it is. */
export interface EffectSite {
    readonly node: Statement;
    readonly declaredNames: readonly string[];
    readonly direct: RegionEffects;
}

/** What each slot reads and writes once every function it names has run. */
export interface ResolvedEffects {
    readonly reads: ReadonlySet<string>;
    readonly writes: ReadonlySet<string>;
}

/**
 * Resolves what each site reads and writes, by these rules:
 * - Naming a function binding, to call it or to hand it on (`[1].map(v)`),
 *   runs it: the site takes the function's reads and writes, transitively.
 * - A function that writes one of its parameters writes every binding the
 *   site passes to a call.
 * - A binding declared from others (`const o = cfg`) may be the same object,
 *   so reading or writing it reads or writes them too.
 */
export function resolveEffects(
    sites: readonly EffectSite[],
    scopes: ScopeIndex,
): ResolvedEffects[] {
    const bodies = functionBodies(
        sites.map((site) => site.node),
        scopes,
    );
    const aliases = new Map<string, Set<string>>();
    for (const site of sites) {
        for (const name of site.declaredNames) {
            if (bodies.has(name)) {
                continue;
            }
            const others = [...site.direct.reads].filter(
                (read) => read !== name && !bodies.has(read),
            );
            if (others.length > 0) {
                aliases.set(name, new Set(others));
            }
        }
    }
    const withAliases = (names: Iterable<string>): Set<string> => {
        const out = new Set<string>();
        const stack = [...names];
        while (stack.length > 0) {
            const name = stack.pop()!;
            if (!out.has(name)) {
                out.add(name);
                stack.push(...(aliases.get(name) ?? []));
            }
        }
        return out;
    };

    return sites.map(({ direct }) => {
        const effects = mergeEffects(emptyEffects(), direct);
        const ran = new Set<string>();
        let pending = [...effects.reads].filter((n) => bodies.has(n));
        while (pending.length > 0) {
            const next: string[] = [];
            for (const name of pending) {
                if (ran.has(name)) {
                    continue;
                }
                ran.add(name);
                const body = bodies.get(name)!;
                mergeEffects(effects, body);
                next.push(...[...body.reads].filter((n) => bodies.has(n)));
            }
            pending = next;
        }
        if (effects.writesParam) {
            effects.args.forEach((n) => effects.writes.add(n));
        }
        return {
            reads: withAliases(effects.reads),
            writes: withAliases(effects.writes),
        };
    });
}
