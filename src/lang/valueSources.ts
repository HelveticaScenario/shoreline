import {
    isIdentifier,
    isNode,
    isTrackStatement,
    type ShorelineNode,
    type TrackStatement,
} from './ast';
import { HeldValues } from './heldValues';
import {
    branchesOf,
    dotMember,
    isFunction,
    isNamedBy,
    linkBefore,
    literalParts,
    propertyName,
    returnedValues,
    unwrapExpression,
} from './nodeQueries';
import type { Binding, ScopeIndex } from './scope';

/** What the declaration of `binding` gives it: its first value, or a function. */
function declaredValue(
    { init, node }: Binding,
    scopes: ScopeIndex,
): ShorelineNode | null {
    const declared = scopes.parentOf(node);
    if (init || !declared || !isNamedBy(declared, node)) {
        return init;
    }
    if (isFunction(declared)) {
        return declared;
    }
    return declared.type === 'VariableDeclarator' && isNode(declared.init)
        ? declared.init
        : null;
}

/**
 * The expressions that `value` gets its value from: its branches, what it holds or
 * returns, or what the member or call that it is was made on. What a call is given
 * is not one.
 */
function sourcesOf(value: ShorelineNode, values: HeldValues): ShorelineNode[] {
    const parts = branchesOf(value) ?? literalParts(value);
    if (parts) {
        return parts;
    }
    if (isFunction(value)) {
        return returnedValues(value);
    }
    const member = dotMember(value);
    const holder = member && values.valueOf(member.object);
    const property =
        holder?.type === 'ObjectExpression' &&
        holder.properties.find((part) => propertyName(part) === member?.name);
    if (property && property.type === 'Property') {
        return [property.value];
    }
    const before = linkBefore(value);
    return before ? [before] : [];
}

/** The tracks whose names `value` can come from, through what the patch holds them in. */
export function namedTracksIn(
    value: ShorelineNode,
    scopes: ScopeIndex,
): ReadonlySet<TrackStatement> {
    const values = new HeldValues(scopes);
    const tracks = new Set<TrackStatement>();
    const reached = new Set([unwrapExpression(value)]);
    for (const node of reached) {
        const binding = isIdentifier(node) ? scopes.resolve(node) : null;
        const label = binding && scopes.parentOf(binding.node);
        if (isTrackStatement(label)) {
            tracks.add(label);
            continue;
        }
        const held = binding && declaredValue(binding, scopes);
        for (const source of held ? [held] : sourcesOf(node, values)) {
            reached.add(unwrapExpression(source));
        }
    }
    return tracks;
}
