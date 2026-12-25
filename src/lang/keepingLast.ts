/** `read`, with its answers for the last `limit` texts it was asked about kept. */
export function keepingLast<V>(
    limit: number,
    read: (text: string) => V,
): (text: string) => V {
    const kept = new Map<string, V>();
    return (text) => {
        const value = kept.has(text) ? kept.get(text)! : read(text);
        kept.delete(text);
        kept.set(text, value);
        if (kept.size > limit) {
            kept.delete(kept.keys().next().value!);
        }
        return value;
    };
}
