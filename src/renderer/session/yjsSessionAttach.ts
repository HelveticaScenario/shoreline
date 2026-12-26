import * as Y from 'yjs';
import { normalizeLf } from '../../shared/sessionPaths';
import { settleEntryFromText, type RendererDocEntry } from './yjsDocEntry';
import type { YjsModelBindingHost } from './yjsModelBindingHost';
import { commitLocalPreview } from './yjsPreview';

/**
 * Moves always-on docs between solo editing and a live session, keeping each
 * `Y.Doc` and its `Y.UndoManager` history across the switch.
 */
export class YjsSessionAttach {
    constructor(
        private readonly docs: ReadonlyMap<string, RendererDocEntry>,
        private readonly host: YjsModelBindingHost,
        private readonly hydrate: (entry: RendererDocEntry) => void,
    ) {}

    shouldBindToSession(docKey: string): boolean {
        return this.host.isConnected() && this.host.isSessionDoc(docKey);
    }

    /**
     * Bind an existing doc to the session. A hydrated doc keeps taking local
     * edits while the session state is fetched (remote updates queue), and the
     * CRDT merge in `hydrateDoc` carries those edits into the session. A drag
     * under way lands first, since hydrating shows the doc's text alone.
     */
    rehydrateExistingForSession(entry: RendererDocEntry): void {
        entry.sessionBound = false;
        commitLocalPreview(entry);
        this.hydrate(entry);
    }

    attachSession(): void {
        if (!this.host.isConnected()) {
            return;
        }
        for (const entry of this.docs.values()) {
            if (
                !entry.disposed &&
                !entry.sessionBound &&
                !entry.hydrating &&
                this.shouldBindToSession(entry.path)
            ) {
                this.rehydrateExistingForSession(entry);
            }
        }
    }

    /**
     * Sends the whole state of renamed docs. An edit sent under the old path
     * after the session renamed the file is lost, and the session holds back
     * every later edit until it has that one.
     */
    resendRenamed(entries: readonly RendererDocEntry[]): void {
        if (!this.host.isConnected()) {
            return;
        }
        for (const entry of entries) {
            if (!entry.disposed && entry.hydrated && entry.sessionBound) {
                this.host.sendUpdate(
                    entry.path,
                    Y.encodeStateAsUpdate(entry.doc),
                    'typing',
                );
            }
        }
    }

    detachSession(): void {
        for (const entry of this.docs.values()) {
            if (entry.disposed) {
                continue;
            }
            entry.hydrateGen += 1;
            entry.hydrating = false;
            entry.sessionBound = false;
            entry.pendingRemote.length = 0;
            this.settleFromModel(entry);
        }
    }

    /**
     * Make an unhydrated doc usable locally by seeding it from its model. A
     * tab whose text is not known yet waits for its model.
     */
    settleFromModel(entry: RendererDocEntry): void {
        const model = this.host.getModel(entry.path);
        const text =
            model && !model.isDisposed()
                ? normalizeLf(model.getValue())
                : entry.preHydrateText;
        if (text !== null) {
            settleEntryFromText(entry, text);
        }
    }
}
