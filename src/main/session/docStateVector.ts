import * as Y from 'yjs';

/** `doc`'s Yjs state vector, base64: every update it holds, by client. */
export function stateVectorOf(doc: Y.Doc): string {
    return Buffer.from(Y.encodeStateVector(doc)).toString('base64');
}

function holds(doc: Y.Doc, stateVector: Map<number, number>): boolean {
    for (const [client, clock] of stateVector) {
        if (Y.getState(doc.store, client) < clock) {
            return false;
        }
    }
    return true;
}

/**
 * Resolves true once `doc` holds every update `stateVector`, base64, names:
 * at once when it does, else as the updates arrive. Resolves false after
 * `timeoutMs`, when `doc` is destroyed first, or when `stateVector` does not
 * decode.
 */
export function whenDocHolds(
    doc: Y.Doc,
    stateVector: string,
    timeoutMs: number,
): Promise<boolean> {
    let wanted: Map<number, number>;
    try {
        wanted = Y.decodeStateVector(Buffer.from(stateVector, 'base64'));
    } catch {
        return Promise.resolve(false);
    }
    if (holds(doc, wanted)) {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        const finish = (held: boolean) => {
            clearTimeout(timer);
            doc.off('update', check);
            doc.off('destroy', gone);
            resolve(held);
        };
        const check = () => {
            if (holds(doc, wanted)) {
                finish(true);
            }
        };
        const gone = () => finish(false);
        const timer = setTimeout(() => finish(false), timeoutMs);
        doc.on('update', check);
        doc.on('destroy', gone);
    });
}
