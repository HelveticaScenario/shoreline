import type { ShorelineNode } from '../ast';
import type { Binding } from '../scope';
import { forEachChildNode } from '../walk';
import { EffectVisitor } from './effectVisitor';
import type { PatchFacts } from './patchFacts';

/** What running some code does, beside giving a value. */
export type Effect =
    /** It gives a `:=` name its value. */
    | 'binds'
    /** It may do anything, as what it runs is not known, or it writes. */
    | 'changes'
    /** It makes an object, so running it once or twice differs. */
    | 'creates'
    /** It may end the function or loop it is in. */
    | 'leaves'
    /** It reads what is in an object, which code may change. */
    | 'members'
    /** It makes modules. */
    | 'modules'
    /** It reads a name that gets new values. */
    | 'names'
    /** It makes something, or can fail, so when and how often it runs shows. */
    | 'runs';

/** What some code does. */
export interface Evaluation {
    effects: ReadonlySet<Effect>;
    /** The names it reads that get new values. */
    read: ReadonlySet<Binding>;
}

/**
 * What running `parts` does, at `at` when it is given. Writes of names that a
 * part declares itself do not count.
 */
export function evaluate(
    parts: readonly ShorelineNode[],
    facts: PatchFacts,
    kinds = facts.kinds,
    at: ShorelineNode | null = null,
): Evaluation {
    const effects = new Set<Effect>();
    const read = new Set<Binding>();
    const visitor = new EffectVisitor(
        facts,
        kinds,
        (effect, _node, name) => {
            effects.add(effect);
            if (name) {
                read.add(name);
            }
        },
        at,
    );
    parts.forEach((part) => visitor.visit(part));
    return { effects, read };
}

/**
 * Where the code of `container` after `from` has first done each thing, as an
 * offset in the patch.
 */
export function timeline(
    container: ShorelineNode,
    from: number,
    facts: PatchFacts,
): ReadonlyMap<Effect, number> {
    const first = new Map<Effect, number>();
    const visitor = new EffectVisitor(
        facts,
        facts.kinds,
        (effect, node) => {
            if (node.start >= from) {
                first.set(
                    effect,
                    Math.min(first.get(effect) ?? Infinity, node.end),
                );
            }
        },
        null,
    );
    forEachChildNode(container, (child) => {
        if (child.end > from) {
            visitor.visit(child);
        }
    });
    return first;
}
