/** `read`, with each object's answer kept for as long as the object is. */
export function oncePer<K extends object, V extends object>(
    read: (key: K) => V,
): (key: K) => V {
    const known = new WeakMap<K, V>();
    return (key) => {
        const value = known.get(key) ?? read(key);
        known.set(key, value);
        return value;
    };
}
