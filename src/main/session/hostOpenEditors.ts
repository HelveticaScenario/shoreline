import type {
    HostSessionOptions,
    SessionCloseRequest,
} from '../../shared/sessionTypes';
import { normalizeLf } from '../../shared/sessionPaths';
import { normalizeRelativePath } from './hostWorkspaceFs';
import {
    deleteMapKeysUnder,
    matchesOrUnder,
    remapMapKeys,
    remapPath,
} from './sessionPathMaps';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface OpenEditorsState {
    openEditors: string[];
    openEditorsRev: number;
}

/**
 * The host's shared list of open editor tabs and the host's own active tab.
 * `openEditorsRev` increases with every broadcast, so peers drop stale lists.
 */
export class HostOpenEditors {
    private openEditors: string[] = [];
    private openEditorsRev = 0;
    private activeEditor: string | null = null;
    /** The highest `untitled:N` this session or the host's buffers have used. */
    private lastUntitled: number;
    /** The guests who asked the host to close each tab: names then, by peer id. */
    private readonly closeRequests = new Map<string, Map<string, string>>();

    constructor(
        options: Pick<
            HostSessionOptions,
            | 'initialActiveEditor'
            | 'initialBuffers'
            | 'initialOpenEditors'
            | 'lastUntitled'
        >,
        private readonly broadcast: (state: OpenEditorsState) => void,
    ) {
        this.lastUntitled = options.lastUntitled ?? 0;
        const seedPaths =
            options.initialOpenEditors ??
            options.initialBuffers?.map((b) => b.path) ??
            [];
        for (const rawPath of seedPaths) {
            try {
                this.add(normalizeRelativePath(rawPath));
            } catch {
                // Skip invalid or external paths.
            }
        }
        if (options.initialActiveEditor) {
            try {
                this.activeEditor = normalizeRelativePath(
                    options.initialActiveEditor,
                );
            } catch {
                this.activeEditor = this.openEditors[0] ?? null;
            }
        } else {
            this.activeEditor = this.openEditors[0] ?? null;
        }
    }

    getState(): OpenEditorsState {
        return {
            openEditors: [...this.openEditors],
            openEditorsRev: this.openEditorsRev,
        };
    }

    isOpen(path: string): boolean {
        return this.openEditors.includes(path);
    }

    requestClose(path: string, peerId: string, name: string): void {
        const asking = this.closeRequests.get(path) ?? new Map();
        asking.set(peerId, name);
        this.closeRequests.set(path, asking);
    }

    /** `currentName` is unknown for a guest who has left. */
    getCloseRequests(
        currentName: (peerId: string) => string | undefined,
    ): SessionCloseRequest[] {
        return [...this.closeRequests].map(([path, asking]) => ({
            names: [...asking].map(([id, name]) => currentName(id) ?? name),
            path,
        }));
    }

    /** Ends the request to close `path`, returning who asked. */
    takeCloseRequest(path: string): string[] {
        const asking = this.closeRequests.get(path);
        this.closeRequests.delete(path);
        return [...(asking?.keys() ?? [])];
    }

    getActiveEditor(): string | null {
        return this.activeEditor;
    }

    setActiveEditor(path: string): void {
        this.activeEditor = path;
    }

    /** Broadcasts the current list under the next revision. */
    publish(): void {
        this.openEditorsRev += 1;
        this.broadcast(this.getState());
    }

    open(normalized: string): void {
        if (this.add(normalized)) {
            this.publish();
        }
    }

    /** Lists `path` as open; returns `false` when it already was. */
    private add(path: string): boolean {
        if (this.openEditors.includes(path)) {
            return false;
        }
        this.openEditors = [...this.openEditors, path];
        const untitled = /^untitled:(\d+)$/i.exec(path);
        if (untitled) {
            this.lastUntitled = Math.max(
                this.lastUntitled,
                Number(untitled[1]),
            );
        }
        return true;
    }

    /**
     * Opens a fresh `untitled:N` buffer holding `content`. A number names one
     * buffer for the whole session, so a peer still holding a closed one, or
     * acting late on it, never takes another for it.
     */
    createUntitled(docs: WorkspaceDocStore, content: string): string {
        const path = `untitled:${this.lastUntitled + 1}`;
        docs.ensureDoc(path, normalizeLf(content));
        this.add(path);
        this.publish();
        return path;
    }

    /** Closes a tab; returns `false` when it was not open. */
    close(normalized: string, afterClose: () => void): boolean {
        if (!this.openEditors.includes(normalized)) {
            return false;
        }
        this.openEditors = this.openEditors.filter((p) => p !== normalized);
        this.closeRequests.delete(normalized);
        if (this.activeEditor === normalized) {
            this.activeEditor = this.openEditors[0] ?? null;
        }
        afterClose();
        this.publish();
        return true;
    }

    /** Drops every tab at or under a deleted path; returns whether the list changed. */
    deletePath(normalized: string): boolean {
        const prevEditorsLen = this.openEditors.length;
        deleteMapKeysUnder(this.closeRequests, normalized);
        this.openEditors = this.openEditors.filter(
            (p) => !matchesOrUnder(p, normalized),
        );
        if (
            this.activeEditor &&
            matchesOrUnder(this.activeEditor, normalized)
        ) {
            this.activeEditor = this.openEditors[0] ?? null;
        }
        return this.openEditors.length !== prevEditorsLen;
    }

    /**
     * Remaps tabs at or under a renamed path, merging duplicates; returns
     * whether the list changed.
     */
    remapPath(oldNorm: string, newNorm: string): boolean {
        let editorsChanged = false;
        remapMapKeys(this.closeRequests, oldNorm, newNorm);
        const nextEditors: string[] = [];
        for (const p of this.openEditors) {
            const remapped = remapPath(p, oldNorm, newNorm);
            if (remapped !== p) {
                editorsChanged = true;
            }
            if (!nextEditors.includes(remapped)) {
                nextEditors.push(remapped);
            }
        }
        if (editorsChanged) {
            this.openEditors = nextEditors;
        }
        if (this.activeEditor) {
            this.activeEditor = remapPath(this.activeEditor, oldNorm, newNorm);
        }
        return editorsChanged;
    }
}
