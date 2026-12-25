import type { Identifier, Program } from './ast';
import type { AnalyzedBinding } from './hoistAnalysis';
import { buildScopes, type Binding } from './scope';
import { nameAt, nodesAt } from './walk';

function analyzed(
    binding: Binding | null,
    bindings: readonly AnalyzedBinding[],
): AnalyzedBinding | null {
    return binding?.kind === 'inline'
        ? (bindings.find(({ node }) => node.id === binding.node) ?? null)
        : null;
}

/**
 * The name at `offset`, or ending there, when it is a `:=` name where it is
 * made or where it is read, and the binding it is for.
 */
export function bindingNameAt(
    program: Program,
    bindings: readonly AnalyzedBinding[],
    offset: number,
): { name: Identifier; binding: AnalyzedBinding } | null {
    const name = nameAt(program, offset) ?? nameAt(program, offset - 1);
    const binding =
        name && analyzed(buildScopes(program).resolve(name), bindings);
    return binding ? { binding, name } : null;
}

/** The `:=` binding that `name` would read if it were written at `offset`. */
export function bindingReadAt(
    program: Program,
    bindings: readonly AnalyzedBinding[],
    name: string,
    offset: number,
): AnalyzedBinding | null {
    const at = nodesAt(program, Math.max(offset - 1, 0)).at(-1) ?? program;
    return analyzed(buildScopes(program).lookUp(name, at), bindings);
}
