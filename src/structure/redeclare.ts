import { RESERVED } from './kinds';
import { type Names, resolveNames, trackName } from './scope';
import { type Syntax, walk } from './syntax';

/**
 * A patch in which no declaration has a name that something else already has
 * or that JavaScript keeps for itself, for the compiler. The last declaration of a name
 * at the top level keeps it, and the others get names of their own.
 */
export function separateNames(patch: Syntax): Syntax {
    const taken = new Set([...walk(patch)].map(({ value }) => value));
    const renamed = new Map<Syntax, string>();
    const rename = (declaration: Syntax) => {
        const { value } = declaration;
        let count = 1;
        while (taken.has(`${value}_${count}`)) {
            count += 1;
        }
        taken.add(`${value}_${count}`);
        renamed.set(declaration, `${value}_${count}`);
    };
    const names = resolveNames(patch);
    const tracks = patch.slots.items
        .filter(({ kind, off }) => kind === 'track' && !off)
        .map(({ value }) => trackName(value));
    renameRepeated(patch, new Set(tracks), rename);
    for (const block of walk(patch)) {
        if (block.kind === 'block') {
            renameRepeated(block, outerNames(block, names), rename);
        }
    }
    for (const node of walk(patch)) {
        const isNamed =
            ['bind', 'decl', 'param', 'track'].includes(node.kind) ||
            names.get(node) === null;
        if (isNamed && RESERVED.has(node.value) && !renamed.has(node)) {
            rename(node);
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

/** Renames each declaration in a list whose name is used, or is used again. */
function renameRepeated(
    { slots }: Syntax,
    used: Set<string>,
    rename: (declaration: Syntax) => void,
): void {
    for (const item of slots.items.toReversed()) {
        if (item.kind === 'decl' && !item.off) {
            if (used.has(item.value)) {
                rename(item);
            }
            used.add(item.value);
        }
    }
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
