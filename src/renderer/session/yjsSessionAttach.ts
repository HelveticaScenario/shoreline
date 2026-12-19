import { normalizeLf } from '../../shared/sessionPaths';
import { settleEntryFromText, type RendererDocEntry } from './yjsDocEntry';
import type { YjsModelBindingHost } from './yjsModelBindingHost';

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
        if (!this.host.isConnected()) {
            return false;
        }
        return this.host.isSessionDoc ? this.host.isSessionDoc(docKey) : true;
    }

    /**
     * Bind an existing doc to the session. A hydrated doc keeps taking local
     * edits while the session state is fetched (remote updates queue), and the
     * CRDT merge in `hydrateDoc` carries those edits into the session.
     */
    rehydrateExistingForSession(entry: RendererDocEntry): void {
        entry.failed = false;
        entry.sessionBound = false;
        if (!entry.hydrated) {
            entry.preHydrateText = entry.text.toJSON();
        }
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

    detachSession(): void {
        for (const entry of this.docs.values()) {
            if (entry.disposed) {
                continue;
            }
            entry.hydrateGen += 1;
            entry.hydrating = false;
            entry.sessionBound = false;
            entry.failed = false;
            entry.pendingRemote.length = 0;
            this.settleFromModel(entry);
        }
    }

    /** Make an unhydrated doc usable locally by seeding it from its model. */
    settleFromModel(entry: RendererDocEntry): void {
        const model = this.host.getModel(entry.path);
        settleEntryFromText(
            entry,
            model && !model.isDisposed()
                ? normalizeLf(model.getValue())
                : (entry.preHydrateText ?? ''),
        );
    }
}
