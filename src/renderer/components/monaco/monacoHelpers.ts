/** The path in the URI of buffer `bufferId`'s model. */
function modelPath(bufferId: string): string {
    const path = bufferId.startsWith('/') ? bufferId : `/${bufferId}`;
    // Every patch is a TypeScript model, .mts; .json keeps its own URI, so
    // keybindings.json and config.json stay JSON models.
    return path.endsWith('.json') ? path : `${path}.mts`;
}

/**
 * The URI of buffer `bufferId`'s model, as text for `Uri.parse`, which cuts a
 * path at a bare `#` or `?` and decodes a `%20`.
 */
export function formatPath(bufferId: string): string {
    return `file://${modelPath(bufferId).replace(/[%#?]/g, encodeURIComponent)}`;
}

/** A model URI's path without the `.mts` that `formatPath` adds. */
export function unformatPath(path: string): string {
    return path.endsWith('.mts') ? path.slice(0, -'.mts'.length) : path;
}

/** Whether `model` is the one `formatPath` names for buffer `bufferId`. */
export function modelShowsBuffer(
    model: { uri: { path: string } } | null | undefined,
    bufferId: string,
): boolean {
    return model?.uri.path === modelPath(bufferId);
}
