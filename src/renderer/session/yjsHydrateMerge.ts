import * as Y from 'yjs';
import {
    CONTENT_KEY,
    HYDRATE_ORIGIN,
    type RendererDocEntry,
} from './yjsDocEntry';

/**
 * Apply Main's session state to a doc that may already hold local history.
 * A doc sharing history with the session (or meeting an empty one) merges, and
 * the returned update carries its local edits to the session; a doc from a
 * distinct history is replaced through `replaceDoc` so the merge never
 * duplicates text. Returns `null` when there is nothing local to push.
 */
export function mergeHydrateState(
    entry: RendererDocEntry,
    state: Uint8Array,
    replaceDoc: () => void,
): Uint8Array | null {
    const localVector = Y.decodeStateVector(Y.encodeStateVector(entry.doc));
    if (localVector.size === 0) {
        Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
        return null;
    }
    const probe = new Y.Doc();
    let sharesHistory = false;
    let remoteEmpty = false;
    let remoteSV: Uint8Array;
    try {
        Y.applyUpdate(probe, state);
        remoteSV = Y.encodeStateVector(probe);
        const remoteVector = Y.decodeStateVector(remoteSV);
        remoteEmpty = probe.getText(CONTENT_KEY).length === 0;
        for (const clientId of localVector.keys()) {
            if (remoteVector.has(clientId)) {
                sharesHistory = true;
                break;
            }
        }
    } finally {
        probe.destroy();
    }
    if (sharesHistory || remoteEmpty) {
        Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
        const diff = Y.encodeStateAsUpdate(entry.doc, remoteSV);
        return diff.byteLength > 2 ? diff : null;
    }
    // Main's doc comes from a distinct CRDT history (e.g. a Guest join or a
    // reconnect to a fresh session).
    replaceDoc();
    Y.applyUpdate(entry.doc, state, HYDRATE_ORIGIN);
    return null;
}
