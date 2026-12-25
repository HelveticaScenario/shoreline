import * as Y from 'yjs';

/**
 * Seeds `doc` from an encoded Yjs state update under `origin`. Returns
 * `false` when `state` is empty or cannot be applied, so the caller seeds
 * from text.
 */
export function seedDocFromYjsState(
    doc: Y.Doc,
    state: Uint8Array | undefined,
    origin: string,
): boolean {
    if (!state || state.byteLength === 0) {
        return false;
    }
    try {
        const bytes =
            state instanceof Uint8Array ? state : new Uint8Array(state);
        Y.applyUpdate(doc, bytes, origin);
        return true;
    } catch {
        // Corrupt or incompatible initial Yjs bytes: fall back to text seeding.
        return false;
    }
}
