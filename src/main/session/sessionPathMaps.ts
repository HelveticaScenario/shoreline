/** `value` with a leading `oldNorm` path segment replaced by `newNorm`. */
export function remapPath(
    value: string,
    oldNorm: string,
    newNorm: string,
): string {
    if (value === oldNorm) {
        return newNorm;
    }
    const prefix = `${oldNorm}/`;
    if (value.startsWith(prefix)) {
        return `${newNorm}/${value.slice(prefix.length)}`;
    }
    return value;
}

export function matchesOrUnder(value: string, target: string): boolean {
    return value === target || value.startsWith(`${target}/`);
}

/**
 * Rekey, in place and in order, every entry of a path-keyed map that sits at
 * or under `oldNorm`. `remapValue` rewrites a moved entry's value. Returns
 * whether any key moved.
 */
export function remapMapKeys<V>(
    map: Map<string, V>,
    oldNorm: string,
    newNorm: string,
    remapValue?: (value: V, newPath: string) => V,
): boolean {
    let changed = false;
    const next: Array<[string, V]> = [];
    for (const [path, value] of map) {
        const mapped = remapPath(path, oldNorm, newNorm);
        if (mapped === path) {
            next.push([path, value]);
        } else {
            changed = true;
            next.push([mapped, remapValue ? remapValue(value, mapped) : value]);
        }
    }
    if (changed) {
        map.clear();
        for (const [path, value] of next) {
            map.set(path, value);
        }
    }
    return changed;
}

/** Delete every entry of a path-keyed map at or under `normalized`. Returns whether any was deleted. */
export function deleteMapKeysUnder<V>(
    map: Map<string, V>,
    normalized: string,
): boolean {
    let changed = false;
    for (const path of [...map.keys()]) {
        if (matchesOrUnder(path, normalized)) {
            map.delete(path);
            changed = true;
        }
    }
    return changed;
}
