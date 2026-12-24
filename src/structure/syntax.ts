import { type Kind, specOf } from './kinds';

/**
 * A piece of a patch as it reads, with no identity. An empty `one` slot is a
 * hole, and so is a value the kind cannot hold, written as ''.
 */
export interface Syntax {
    readonly kind: Kind;
    readonly value: string;
    /** Commented out: kept in the tree, left out of every run. */
    readonly off: boolean;
    /** Whether a blank line comes before it. */
    readonly gap: boolean;
    readonly slots: Readonly<Record<string, readonly Syntax[]>>;
}

export function node(
    kind: Kind,
    value = '',
    slots: Record<string, readonly (Syntax | null)[]> = {},
): Syntax {
    const filled = Object.fromEntries(
        Object.keys(specOf(kind).slots).map((slot) => [
            slot,
            (slots[slot] ?? []).filter(
                (child): child is Syntax => child !== null && !isEmpty(child),
            ),
        ]),
    );
    return { gap: false, kind, off: false, slots: filled, value };
}

/** Whether a chain holds nothing, which is the same as a hole. */
export const isEmpty = ({ kind, slots }: Syntax) =>
    kind === 'chain' && slots.head.length + slots.steps.length === 0;

/** Every node of a piece of syntax, parents first. */
export function* walk(root: Syntax): Generator<Syntax> {
    const stack = [root];
    while (stack.length > 0) {
        const at = stack.pop()!;
        yield at;
        for (const children of Object.values(at.slots)) {
            stack.push(...children);
        }
    }
}

const keys = new WeakMap<Syntax, string>();
const playedKeys = new WeakMap<Syntax, string>();

/** A text two pieces of syntax share exactly when they read the same. */
export const keyOf = (syntax: Syntax) => makeKey(syntax, keys, () => true);

/** A text two pieces of syntax share exactly when they play the same. */
export const playedKeyOf = (syntax: Syntax) =>
    makeKey(syntax, playedKeys, ({ off }) => !off);

function makeKey(
    syntax: Syntax,
    known: WeakMap<Syntax, string>,
    counts: (child: Syntax) => boolean,
): string {
    let key = known.get(syntax);
    if (key === undefined) {
        const slots = Object.keys(syntax.slots)
            .sort()
            .map((slot) => {
                const children = syntax.slots[slot].filter(counts);
                return `${slot}[${children.map((each) => makeKey(each, known, counts)).join()}]`;
            });
        key = `${syntax.off ? '~' : ''}${syntax.kind}${JSON.stringify(syntax.value)}${slots.join('')}`;
        known.set(syntax, key);
    }
    return key;
}
