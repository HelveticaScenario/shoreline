import type { HostSessionOptions } from '../../shared/sessionTypes';
import { normalizeLf } from '../../shared/sessionPaths';
import { normalizeRelativePath } from './hostWorkspaceFs';
import { matchesOrUnder, remapPath } from './sessionPathMaps';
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

    constructor(
        options: Pick<
            HostSessionOptions,
            'initialActiveEditor' | 'initialBuffers' | 'initialOpenEditors'
        >,
        private readonly broadcast: (state: OpenEditorsState) => void,
    ) {
        const seedPaths =
            options.initialOpenEditors ??
            options.initialBuffers?.map((b) => b.path) ??
            [];
        for (const rawPath of seedPaths) {
            try {
                const norm = normalizeRelativePath(rawPath);
                if (!this.openEditors.includes(norm)) {
                    this.openEditors.push(norm);
                }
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
        if (!this.openEditors.includes(normalized)) {
            this.openEditors = [...this.openEditors, normalized];
            this.publish();
        }
    }

    /** Opens a fresh `untitled:N` buffer holding `content`. */
    createUntitled(docs: WorkspaceDocStore, content: string): string {
        const used = new Set<number>();
        for (const p of this.openEditors) {
            const match = /^untitled:(\d+)$/i.exec(p);
            if (match) {
                used.add(Number(match[1]));
            }
        }
        let n = 1;
        while (used.has(n) || docs.has(`untitled:${n}`)) {
            n += 1;
        }
        const path = `untitled:${n}`;
        docs.ensureDoc(path, normalizeLf(content));
        this.openEditors = [...this.openEditors, path];
        this.publish();
        return path;
    }

    /** Closes a tab; returns `false` when it was not open. */
    close(normalized: string, afterClose: () => void): boolean {
        if (!this.openEditors.includes(normalized)) {
            return false;
        }
        this.openEditors = this.openEditors.filter((p) => p !== normalized);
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
