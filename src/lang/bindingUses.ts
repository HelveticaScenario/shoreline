import {
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    type Identifier,
    type Program,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import type { AnalyzedBinding } from './hoistAnalysis';
import { FUNCTION_TYPES, isFunction } from './nodeQueries';
import { runsLate } from './runOrder';
import { buildScopes, type Binding, type ScopeIndex } from './scope';
import { isWritten } from './scopeNames';
import { containsSpan } from './spans';

/** Nodes whose names are read by the checker alone. */
const TYPE_ONLY_PARENTS = new Set([
    'TSExpressionWithTypeArguments',
    'TSTypeQuery',
    'TSTypeReference',
]);

function contains(outer: unknown, inner: ShorelineNode): boolean {
    return isNode(outer) && containsSpan(outer, inner);
}

/** Whether `child` of `parent` runs after the binding, or not when `parent` does. */
function runsLater(
    child: ShorelineNode,
    parent: ShorelineNode,
    binding: ShorelineNode,
): boolean {
    if (isFunction(parent) || TYPE_ONLY_PARENTS.has(parent.type)) {
        return true;
    }
    return (
        (parent.type === 'PropertyDefinition' &&
            !parent.static &&
            child === parent.value) ||
        (runsLate(parent, child) &&
            contains(parent, binding) &&
            !contains(child, binding))
    );
}

/**
 * Whether `use` reads a `:=` name before its value is set, as the statement
 * that binds it runs. Reads in earlier statements are the checker's to report.
 */
function readsEarly(
    use: Identifier,
    { hoist, node }: AnalyzedBinding,
    scopes: ScopeIndex,
): boolean {
    if (use.start >= node.end || !contains(hoist.node, use)) {
        return false;
    }
    let child: ShorelineNode = use;
    while (child !== hoist.node) {
        const parent = scopes.parentOf(child);
        if (!parent || runsLater(child, parent, node)) {
            return false;
        }
        child = parent;
    }
    return true;
}

/** Nodes whose inside the checker reads apart from the code around them. */
const READ_APART = new Set([
    ...FUNCTION_TYPES,
    'PropertyDefinition',
    'TSCallSignatureDeclaration',
    'TSConstructSignatureDeclaration',
    'TSConstructorType',
    'TSFunctionType',
    'TSMethodSignature',
]);

/**
 * Whether a `typeof` before `binding` reads its name's type. No type that comes
 * from its value is known there.
 */
export function typeIsReadEarly(
    { node }: AnalyzedBinding,
    scopes: ScopeIndex,
): boolean {
    const binding = scopes.resolve(node.id as Identifier);
    const uses = binding ? scopes.references(binding) : [];
    return uses.some((use) => {
        let around: ShorelineNode | null = use;
        let inTypeQuery = false;
        while (around && !contains(around, node)) {
            if (READ_APART.has(around.type)) {
                return false;
            }
            inTypeQuery ||= around.type === 'TSTypeQuery';
            around = scopes.parentOf(around);
        }
        return inTypeQuery && use.start < node.start;
    });
}

/** The error at a `:=` name that its block already declares. */
function nameTakenMessage(name: string): string {
    return `\`${name}\` is already a name here: \`:=\` sets a name once, like \`const\`.`;
}

/**
 * Whether the block a `:=` name is declared in has another declaration of it,
 * or is the body of a function or `catch` with a parameter of that name.
 */
function isDeclaredAgain(binding: Binding, scopes: ScopeIndex): boolean {
    const { name, scope } = binding;
    if (scope.bindings.get(name) !== binding) {
        return true;
    }
    const outer = scope.parent;
    const param = outer?.bindings.get(name);
    return (
        outer !== null &&
        (param?.kind === 'param' || param?.kind === 'catch') &&
        scopes.parentOf(scope.node) === outer.node
    );
}

/**
 * Errors for `:=` names that are given a new value, declared again in their
 * block, or read too early.
 */
export function bindingUseErrors(
    program: Program,
    bindings: readonly AnalyzedBinding[],
): (SourceSpan & { message: string })[] {
    if (bindings.length === 0) {
        return [];
    }
    const scopes = buildScopes(program);
    const errors: (SourceSpan & { message: string })[] = [];
    for (const analyzed of bindings) {
        const { name, node } = analyzed;
        const binding = scopes.resolve(node.id as Identifier);
        // A track's name taken by `:=` is the track label's to report.
        if (!binding || binding.kind === 'track') {
            continue;
        }
        if (binding.node !== node.id || isDeclaredAgain(binding, scopes)) {
            errors.push({
                end: node.id.end,
                message: nameTakenMessage(name),
                start: node.id.start,
            });
            continue;
        }
        for (const use of scopes.references(binding)) {
            if (!isIdentifier(use)) {
                continue;
            }
            const parent = scopes.parentOf(use);
            if (isInlineBindingExpression(parent) && parent.id === use) {
                continue;
            }
            const message = isWritten(use, scopes)
                ? `\`${name}\` cannot get a new value: \`:=\` sets a name once, like \`const\`.`
                : readsEarly(use, analyzed, scopes)
                  ? `\`${name}\` is used before \`${name} :=\` gives it a value.`
                  : null;
            if (message !== null) {
                errors.push({ end: use.end, message, start: use.start });
            }
        }
    }
    return errors;
}
