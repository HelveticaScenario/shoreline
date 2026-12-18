import type { ShorelineNode } from '../ast';
import { lineHead } from '../edits/sourceText';
import { NameUses } from '../effects/nameUses';
import { resolveHoistTarget } from '../hoistAnalysis';
import { isListed } from '../nodeQueries';
import type { ParseResult } from '../parser';
import { maySkip } from '../runOrder';
import type { Binding, ScopeIndex } from '../scope';
import { containsSpan } from '../spans';
import type { AncestorStep, PlacedNode } from '../walk';

/** Where a declaration goes so that code in `node` can use it. */
export interface Place {
    /** Before a statement, or in a block made around `node`. */
    kind: 'statement' | 'arrow' | 'braceless';
    node: ShorelineNode;
    /** What holds `node`. */
    owner: ShorelineNode;
    /** Whether the code to move may not run each time `node` does. */
    conditional: boolean;
    /** Whether the code to move runs once for each instance of a class. */
    perInstance: boolean;
}

/** The statement around a node that stands in a list, and that list. */
export function listedStatement({ node, path }: PlacedNode): {
    statement: ShorelineNode;
    list: ShorelineNode;
    /** What is between the list and the node. */
    inside: readonly AncestorStep[];
} {
    const at = path.findLastIndex(isListed);
    return {
        inside: path.slice(at + 1),
        list: path[at].node,
        statement: path[at + 1]?.node ?? node,
    };
}

/**
 * The innermost place a constant holding `value` can go, or null where there
 * is none: a constant never leaves the function or the loop its value is in.
 */
export function constantPlace(value: PlacedNode): Place | null {
    let { node, path } = value;
    let conditional = false;
    let perInstance = false;
    while (true) {
        const resolved = resolveHoistTarget(node, path, true);
        const chain = [...path.map((step) => step.node), node];
        if ('target' in resolved && resolved.target.kind !== 'branch') {
            const { kind, node: target } = resolved.target;
            const at = chain.indexOf(target);
            return {
                conditional: conditional || path.slice(at).some(maySkip),
                kind,
                node: target,
                owner: chain[at - 1],
                perInstance,
            };
        }
        let outer: number;
        if ('target' in resolved) {
            outer = chain.indexOf(resolved.target.node) - 1;
            if (chain[outer].type === 'SpreadElement') {
                outer--;
            }
        } else {
            // A class field: its class is two nodes out.
            outer = path.findLastIndex(
                (step) =>
                    step.node.type === 'PropertyDefinition' ||
                    step.childKey === 'params' ||
                    step.node.type === 'BlockStatement' ||
                    step.node.type === 'BlockExpression',
            );
            if (path[outer]?.node.type !== 'PropertyDefinition') {
                return null;
            }
            outer -= 2;
            perInstance = true;
        }
        conditional = true;
        node = chain[outer];
        path = path.slice(0, outer);
    }
}

/** Whether code placed in `owner` can use `binding` by its name. */
export function isVisibleIn(
    owner: ShorelineNode,
    binding: Binding,
    scopes: ScopeIndex,
): boolean {
    return scopes.lookUp(binding.name, owner) === binding;
}

/** Where a declaration before `statement` goes: above the comments on it. */
export function insertionOffset(
    { comments, source }: ParseResult,
    statement: ShorelineNode,
): number {
    let at = statement.start;
    for (const comment of comments.toReversed()) {
        if (
            comment.end > at ||
            !/^[ \t]*(?:\r\n|\r|\n)[ \t]*$/.test(
                source.slice(comment.end, at),
            ) ||
            lineHead(source, comment.start).trim() !== ''
        ) {
            continue;
        }
        at = comment.start;
    }
    if (at === statement.start) {
        // The `;` that keeps a statement apart from the one above it.
        const guard = /^\s*(;\s*)$/.exec(lineHead(source, at));
        return guard ? at - guard[1].length : at;
    }
    // Comments that open the patch are about all of it, unless one steers the
    // checker or control panel and has to stay next to its line.
    return source.slice(0, at).trim() === '' &&
        !/@(?:ts-(?:ignore|expect-error)|collapsed)\b/.test(
            source.slice(at, statement.start),
        )
        ? statement.start
        : at;
}

/** Whether every name `value` uses can be used at `place`, with its value. */
export function hasItsNames(
    place: Place,
    value: ShorelineNode,
    uses: NameUses,
): boolean {
    const { scopes } = uses;
    return uses.usedIn(value).every((use) => {
        const binding = scopes.resolve(use)!;
        const { kind, node } = binding;
        return (
            isVisibleIn(place.owner, binding, scopes) &&
            (kind === 'track' ||
                kind === 'function' ||
                !containsSpan(place.node, node))
        );
    });
}
