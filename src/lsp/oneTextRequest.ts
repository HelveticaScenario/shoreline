import { LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';
import type { DocumentStore } from './documentStore';
import { untilAborted } from './responseError';

/**
 * What `run` answers about `uri`. The answer's positions are in the text
 * `run` began with, so it rejects with ContentModified when that changed.
 * Where it reads checked code, it answers about the text once its `:=`
 * names have their expected types, so it runs again when they settle
 * while it runs.
 */
export async function runOnOneText(
    docs: Pick<DocumentStore, 'get' | 'settled'>,
    uri: string,
    run: () => Promise<unknown>,
    signal: AbortSignal,
    isChecked: boolean,
): Promise<unknown> {
    const settled = () =>
        isChecked ? untilAborted(docs.settled(uri), signal) : Promise.resolve();
    const asked = docs.get(uri);
    const isAsked = () => {
        const now = docs.get(uri);
        return (
            now?.opening === asked?.opening && now?.version === asked?.version
        );
    };
    const changed = () =>
        new ResponseError(LSPErrorCodes.ContentModified, `${uri} changed`);
    while (true) {
        await settled();
        const doc = docs.get(uri);
        if (!isAsked()) {
            throw changed();
        }
        const [answer] = await Promise.allSettled([run()]);
        await settled();
        if (!isAsked()) {
            throw changed();
        }
        if (isChecked && docs.get(uri) !== doc) {
            continue;
        }
        if (answer.status === 'rejected') {
            throw answer.reason;
        }
        return answer.value;
    }
}
