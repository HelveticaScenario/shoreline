import {
    isBlockExpression,
    isIdentifier,
    isInlineBindingExpression,
    isTrackStatement,
    isValueBindingStatement,
    type ShorelineNode,
} from './ast';
import { unwrapAssertions } from './nodeQueries';
import type { ScopeIndex } from './scope';

/** How many names a track's signal is followed back through. */
const MAX_NAMES_TO_TRACK = 4;

/**
 * Whether a mono track's label plays `node`: through the chain calls,
 * `? :` branches, block expressions, and `:=` / `~` names around it, and
 * through a name a label plays.
 */
export function isPlayedMono(
    node: ShorelineNode,
    scopes: ScopeIndex,
    names = 0,
): boolean {
    let value = node;
    let parent = scopes.parentOf(value);
    while (parent && !isTrackStatement(parent)) {
        if (namePlaysMono(value, parent, scopes, names)) {
            return true;
        }
        const isBlockTail =
            parent.type === 'ExpressionStatement' &&
            parent.expression === value &&
            (() => {
                const owner = scopes.parentOf(parent);
                return isBlockExpression(owner) && owner.body.at(-1) === parent;
            })();
        if (isBlockTail) {
            value = scopes.parentOf(parent)!;
            parent = scopes.parentOf(value);
            continue;
        }
        const goesOn =
            ('object' in parent && parent.object === value) ||
            ('callee' in parent && parent.callee === value) ||
            unwrapAssertions(parent) !== parent ||
            (isInlineBindingExpression(parent) && parent.right === value) ||
            (parent.type === 'ConditionalExpression' && parent.test !== value);
        if (!goesOn) {
            return false;
        }
        value = parent;
        parent = scopes.parentOf(value);
    }
    return (
        isTrackStatement(parent) &&
        parent.body === value &&
        parent.label.parsed.mono
    );
}

/** Whether a mono track plays a name that `parent` gives `value` to. */
function namePlaysMono(
    value: ShorelineNode,
    parent: ShorelineNode,
    scopes: ScopeIndex,
    names: number,
): boolean {
    if (names >= MAX_NAMES_TO_TRACK) {
        return false;
    }
    if (isValueBindingStatement(parent) && parent.body === value) {
        const binding = scopes.root.bindings.get(parent.label.raw);
        return (
            binding !== undefined &&
            scopes
                .references(binding)
                .some((ref) => isPlayedMono(ref, scopes, names + 1))
        );
    }
    const named = isInlineBindingExpression(parent)
        ? parent.right === value
        : parent.type === 'VariableDeclarator' && parent.init === value;
    const id = named && 'id' in parent ? parent.id : null;
    const binding = isIdentifier(id) ? scopes.resolve(id) : null;
    return (
        binding !== null &&
        scopes
            .references(binding)
            .some((name) => isPlayedMono(name, scopes, names + 1))
    );
}
