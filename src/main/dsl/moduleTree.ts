/** Values by dotted name, a tree for each namespace. */
export class ModuleTree<T> extends Map<string, T | ModuleTree<T>> {}

/** The tree of `entries`, each a dotted name and its value, in their order. */
export function moduleTree<T>(
    entries: Iterable<readonly [string, T]>,
): ModuleTree<T> {
    const root = new ModuleTree<T>();
    for (const [name, value] of entries) {
        const segments = name.split('.');
        const leaf = segments.pop()!;
        let node = root;
        for (const segment of segments) {
            const child = node.get(segment) ?? new ModuleTree<T>();
            if (!(child instanceof ModuleTree)) {
                throw new Error(
                    `${segment} of ${name} is both a module and a namespace`,
                );
            }
            node.set(segment, child);
            node = child;
        }
        if (node.has(leaf)) {
            throw new Error(`The name ${name} is taken twice`);
        }
        node.set(leaf, value);
    }
    return root;
}
