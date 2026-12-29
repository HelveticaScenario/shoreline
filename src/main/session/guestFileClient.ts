import type { GuestTransport } from './guestTransport';
import { normalizeRelativePath } from './hostWorkspaceFs';
import type { WorkspaceDocStore } from './workspaceDoc';

/**
 * Guest-side workspace file operations over Host RPC, tracking in-flight opens
 * so concurrent callers never read an unhydrated placeholder Yjs doc.
 */
export class GuestFileClient {
    private readonly inFlightOpens = new Map<
        string,
        Promise<{ content: string; savedContent: string; state: Uint8Array }>
    >();

    constructor(
        private readonly docs: WorkspaceDocStore,
        private readonly transport: GuestTransport,
        private readonly isDisposed: () => boolean,
        private readonly isConnected: () => boolean,
    ) {}

    isOpening(normalizedPath: string): boolean {
        return this.inFlightOpens.has(normalizedPath);
    }

    clearPendingOpens(): void {
        this.inFlightOpens.clear();
    }

    async openFile(
        relativePath: string,
    ): Promise<{ content: string; savedContent: string; state: Uint8Array }> {
        const normalized = normalizeRelativePath(relativePath);
        const inFlight = this.inFlightOpens.get(normalized);
        if (inFlight) {
            return inFlight;
        }
        const existing = this.docs.getContent(normalized);
        const existingState = this.docs.encodeState(normalized);
        if (existing !== null && existingState !== null) {
            return {
                content: existing,
                savedContent: this.docs.getSavedContent(normalized) ?? existing,
                state: existingState,
            };
        }

        const placeholder = this.docs.ensureDoc(normalized);
        const task = (async () => {
            try {
                const res = (await this.transport.sendRpc('openFile', {
                    path: normalized,
                })) as { id: string; savedContent: string };
                if (this.isDisposed()) {
                    throw new Error('Session closed');
                }
                const currentPath = placeholder.path;
                this.docs.setId(currentPath, res.id);
                this.docs.markSaved(currentPath, res.savedContent);
                const content =
                    this.docs.getContent(currentPath) ?? res.savedContent;
                const state =
                    this.docs.encodeState(currentPath) ?? new Uint8Array();
                return { content, savedContent: res.savedContent, state };
            } catch (err) {
                this.docs.closeIfSame(placeholder.doc);
                throw err;
            }
        })().finally(() => {
            this.inFlightOpens.delete(normalized);
        });

        this.inFlightOpens.set(normalized, task);
        return task;
    }

    /**
     * Syncs every open file again after the connection was lost, both ways.
     * Returns the text the host has saved of each, by its path there, or null
     * for one that the host no longer has.
     */
    async reopenAll(): Promise<
        { path: string; savedContent: string | null }[]
    > {
        const reopened = await Promise.all(
            this.docs.all
                .filter(({ path }) => !this.isOpening(path))
                .map(async ({ id, path }) => {
                    const { savedContent } =
                        (await this.transport.sendRpcBeforeSync('reopenFile', {
                            id,
                            path,
                        })) as { savedContent: string | null };
                    return { id, savedContent };
                }),
        );
        return reopened.flatMap(({ id, savedContent }) => {
            const path = this.docs.pathOf(id);
            return path === null ? [] : [{ path, savedContent }];
        });
    }

    closeFile(relativePath: string): void {
        const normalized = normalizeRelativePath(relativePath);
        this.docs.close(normalized);
        if (this.isConnected()) {
            void this.transport
                .sendRpcBeforeSync('closeFile', { path: normalized })
                .catch(() => {});
        }
    }

    saveFile(relativePath: string): Promise<{ savedContent: string }> {
        return this.transport.sendRpc('saveFile', {
            path: normalizeRelativePath(relativePath),
        }) as Promise<{ savedContent: string }>;
    }

    async writeFileContent(
        relativePath: string,
        content: string,
    ): Promise<{ path: string; savedContent: string }> {
        const normalized = normalizeRelativePath(relativePath);
        const existed = this.docs.has(normalized);
        const placeholder = existed ? null : this.docs.ensureDoc(normalized);
        try {
            const res = (await this.transport.sendRpc('writeFile', {
                content,
                path: normalized,
            })) as { id: string; path: string; savedContent: string };
            const current = placeholder ? placeholder.path : normalized;
            this.docs.setId(current, res.id);
            this.docs.markSaved(current, res.savedContent);
            return { path: res.path, savedContent: res.savedContent };
        } catch (err) {
            if (placeholder) {
                this.docs.closeIfSame(placeholder.doc);
            }
            throw err;
        }
    }

    createFolder(relativePath: string): Promise<{ path: string }> {
        return this.transport.sendRpc('createFolder', {
            path: normalizeRelativePath(relativePath),
        }) as Promise<{ path: string }>;
    }

    renamePath(
        oldPath: string,
        newPath: string,
    ): Promise<{ oldPath: string; newPath: string }> {
        return this.transport.sendRpc('renamePath', {
            newPath: normalizeRelativePath(newPath),
            oldPath: normalizeRelativePath(oldPath),
        }) as Promise<{ oldPath: string; newPath: string }>;
    }

    async deletePath(relativePath: string): Promise<void> {
        await this.transport.sendRpc('deletePath', {
            path: normalizeRelativePath(relativePath),
        });
    }
}
