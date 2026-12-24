import { RESERVED } from './kinds';
import { type Names, resolveNames, trackName } from './scope';
import { type Syntax, walk } from './syntax';

/**
 * How each declaration in a list starts. The first of a name says `const`, or
 * `let` if a later line gives the name another value; the others say nothing.
 */
export function declaringWords(
    items: readonly Syntax[],
): ReadonlyMap<Syntax, string> {
    const words = new Map<Syntax, string>();
    const first = new Map<string, Syntax>();
    for (const item of items) {
        if (item.kind !== 'decl') {
            continue;
        }
        const earlier = first.get(item.value);
        words.set(item, earlier ? '' : 'const ');
        if (earlier) {
            words.set(earlier, 'let ');
        } else if (!item.off && item.value) {
            first.set(item.value, item);
        }
    }
    return words;
}

/**
 * A patch in which no declaration has a name that a track or something around
 * it already has or that JavaScript keeps for itself, for the compiler. Lines
 * that give one name its values keep sharing it.
 */
export function separateNames(patch: Syntax): Syntax {
    const taken = new Set([...walk(patch)].map(({ value }) => value));
    const renamed = new Map<Syntax, string>();
    const freshName = (value: string) => {
        let count = 1;
        while (taken.has(`${value}_${count}`)) {
            count += 1;
        }
        taken.add(`${value}_${count}`);
        return `${value}_${count}`;
    };
    const renameIn = ({ slots }: Syntax, used: ReadonlySet<string>) => {
        const fresh = new Map<string, string>();
        for (const item of slots.items) {
            const { kind, off, value } = item;
            const isTaken = used.has(value) || RESERVED.has(value);
            if (kind === 'decl' && !off && isTaken) {
                fresh.set(value, fresh.get(value) ?? freshName(value));
                renamed.set(item, fresh.get(value)!);
            }
        }
    };
    const names = resolveNames(patch);
    const tracks = patch.slots.items
        .filter(({ kind, off }) => kind === 'track' && !off)
        .map(({ value }) => trackName(value));
    renameIn(patch, new Set(tracks));
    for (const block of walk(patch)) {
        if (block.kind === 'block') {
            renameIn(block, outerNames(block, names));
        }
    }
    for (const node of walk(patch)) {
        const isNamed =
            ['bind', 'param', 'track'].includes(node.kind) ||
            names.get(node) === null;
        if (isNamed && RESERVED.has(node.value)) {
            renamed.set(node, freshName(node.value));
        }
    }
    if (renamed.size === 0) {
        return patch;
    }
    const rebuild = (syntax: Syntax): Syntax => {
        const meant = names.get(syntax) ?? syntax;
        return {
            ...syntax,
            slots: Object.fromEntries(
                Object.entries(syntax.slots).map(([slot, children]) => [
                    slot,
                    children.map(rebuild),
                ]),
            ),
            value: renamed.get(meant) ?? syntax.value,
        };
    };
    return rebuild(patch);
}

/**
 * The names a block reads from around it. JavaScript gives a name in a block
 * one meaning throughout, so a declaration there cannot have one of them.
 */
function outerNames(block: Syntax, names: Names): Set<string> {
    const inside = new Set(walk(block));
    const outer = [...inside].filter((node) => {
        const meant = names.get(node);
        return meant && !inside.has(meant);
    });
    return new Set(outer.map(({ value }) => value));
}
