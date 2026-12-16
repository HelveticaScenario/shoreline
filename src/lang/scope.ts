import {
    isIdentifier,
    type Expression,
    type Identifier,
    type Program,
    type ShorelineNode,
    type ValueBindingReference,
} from './ast';
import { isNamedBy, listedStatements } from './nodeQueries';
import { oncePer } from './oncePer';
import { ScopeBuilder } from './scopeBuilder';
import type { NameMeaning } from './scopeNames';

export type BindingKind =
    | 'const'
    | 'let'
    | 'var'
    | 'param'
    | 'function'
    | 'class'
    | 'enum'
    | 'namespace'
    | 'import'
    | 'catch'
    | 'track'
    | 'inline';

export interface Binding {
    name: string;
    kind: BindingKind;
    /** The declaring name; a parameter's or variable's runs to its type's end. */
    node: Identifier;
    /** The value of a `const` or a `:=` name that nothing else writes. */
    init: Expression | null;
    scope: Scope;
}

/**
 * A region of the patch with names of its own. Code that lowering wraps in a
 * block or function to hold a `:=` name is a scope too, so a node can have two.
 */
export interface Scope {
    node: ShorelineNode;
    parent: Scope | null;
    bindings: ReadonlyMap<string, Binding>;
}

export interface ScopeIndex {
    root: Scope;
    /** Every scope of the patch. */
    all: ReadonlySet<Scope>;
    /** The scope `node` makes, or else the innermost one around it. */
    scopeAt(node: ShorelineNode): Scope;
    /** The scopes that `scopeAt` gives and those around it, innermost first. */
    scopesAround(node: ShorelineNode): Scope[];
    /** The binding that `name` is for a value at `node`, or null for none. */
    lookUp(name: string, node: ShorelineNode): Binding | null;
    /** What kind of thing a name must mean where it is used, or null elsewhere. */
    meaningOf(node: ShorelineNode): NameMeaning | null;
    /** The binding `identifier` names, or null for a global. */
    resolve(identifier: Identifier | ValueBindingReference): Binding | null;
    /** Every identifier that names `binding`, but not `binding.node`. */
    references(
        binding: Binding,
    ): readonly (Identifier | ValueBindingReference)[];
    /** The names that declare `binding`: a function can have several. */
    declarationsOf(binding: Binding): Identifier[];
    parentOf(node: ShorelineNode): ShorelineNode | null;
}

/** The names in `program`, where each can be used, and what uses it. */
export const buildScopes = oncePer((program: Program): ScopeIndex => {
    const { all, bindings, parents, references, root, scopes, uses } =
        new ScopeBuilder(program);
    const index: ScopeIndex = {
        all,
        declarationsOf: (binding) => [
            binding.node,
            ...index
                .references(binding)
                .filter(
                    (name): name is Identifier =>
                        isIdentifier(name) &&
                        isNamedBy(index.parentOf(name), name),
                ),
        ],
        lookUp: (name, node) =>
            index
                .scopesAround(node)
                .find((scope) => scope.bindings.has(name))
                ?.bindings.get(name) ?? null,
        meaningOf: (node) => uses.get(node) ?? null,
        parentOf: (node) => parents.get(node) ?? null,
        references: (binding) => references.get(binding) ?? [],
        resolve: (identifier) => bindings.get(identifier) ?? null,
        root,
        scopeAt: (node) => scopes.get(node) ?? root,
        scopesAround: (node) => {
            const around: Scope[] = [];
            let scope: Scope | null = index.scopeAt(node);
            for (; scope; scope = scope.parent) {
                around.push(scope);
            }
            return around;
        },
    };
    return index;
});

/** Whether `statement` is in a list of statements. */
export function isInList(
    statement: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    const parent = scopes.parentOf(statement);
    return !!parent && !!listedStatements(parent)?.includes(statement);
}
