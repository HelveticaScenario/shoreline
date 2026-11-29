/**
 * The editor-facing half of an inline panel controller: the panels of the
 * committed patch run, their view zones, live-state polling while a shown
 * panel needs it, and the edit sequence that orders panel changes against
 * queued patch runs.
 */
import type { editor } from 'monaco-editor';

import type { CodeStyle } from '../dsl/listEdits';
import type { WritablePanel } from './codeWriter';
import { LivePoller } from './livePoller';
import {
    type AnchoredSetup,
    type ZoneStyle,
    removeZone,
    sizeZones,
    syncZones,
} from './zoneHost';

export interface HostedPanel extends WritablePanel {
    def: { key: string };
}

export interface InlinePanelHostDeps {
    setModuleParam: (
        moduleId: string,
        moduleType: string,
        params: unknown,
    ) => Promise<unknown>;
    getModuleStates: () => Promise<Record<string, unknown>>;
}

export abstract class InlinePanelHost<
    P extends HostedPanel,
    S extends AnchoredSetup,
> {
    protected readonly panels = new Map<string, P>();
    protected editSeq = 0;
    private editorSubs: { dispose(): void }[] = [];
    private readonly livePoller: LivePoller;
    editor: editor.IStandaloneCodeEditor | null = null;
    setup: S | null = null;
    codeStyle: CodeStyle | null = null;

    constructor(
        private readonly hostDeps: InlinePanelHostDeps,
        private readonly zoneStyle: ZoneStyle,
    ) {
        this.livePoller = new LivePoller(hostDeps.getModuleStates, (states) =>
            this.onModuleStates(states),
        );
    }

    /** Route one poll of the engine's module states to the panels. */
    protected abstract onModuleStates(states: Record<string, unknown>): void;

    /** Whether a shown panel needs its module's live state polled. */
    protected abstract wantsLive(panel: P): boolean;

    abstract render(panel: P): void;

    setModuleParam(
        moduleId: string,
        moduleType: string,
        params: unknown,
    ): Promise<unknown> {
        return this.hostDeps.setModuleParam(moduleId, moduleType, params);
    }

    nextEditSeq(): number {
        return ++this.editSeq;
    }

    /** Formatting for inserted code (the user's Prettier options). */
    setCodeStyle(style: CodeStyle): void {
        this.codeStyle = style;
    }

    attachEditor(next: editor.IStandaloneCodeEditor | null): void {
        if (next === this.editor) {
            return;
        }
        for (const panel of this.panels.values()) {
            removeZone(this.editor, panel);
        }
        for (const sub of this.editorSubs) {
            sub.dispose();
        }
        this.editorSubs = [];
        this.editor = next;
        if (next) {
            this.editorSubs = [
                next.onDidChangeModelContent(() => this.syncZones()),
                next.onDidChangeModel(() => this.syncZones()),
                next.onDidLayoutChange(() =>
                    sizeZones(next, this.panels.values()),
                ),
            ];
        }
        this.syncZones();
        this.updateLivePolling();
    }

    /** Stop polling and drop every zone. */
    protected disposeHost(): void {
        this.livePoller.setActive(false);
        this.attachEditor(null);
        this.panels.clear();
    }

    protected syncZones(): void {
        if (!this.editor) {
            return;
        }
        const added = syncZones(
            this.editor,
            this.setup,
            this.panels.values(),
            this.zoneStyle,
        );
        if (added === null) {
            return;
        }
        for (const panel of added) {
            this.render(panel);
        }
        this.updateLivePolling();
    }

    /** Poll live state while a shown panel wants it, and only then. */
    protected updateLivePolling(): void {
        this.livePoller.setActive(
            [...this.panels.values()].some(
                (p) => p.zone !== null && this.wantsLive(p),
            ),
        );
    }

    /** Swap in the committed run's panels, dropping the zones of the rest. */
    protected replacePanels(next: Map<string, P>, stale: Iterable<P>): void {
        for (const panel of stale) {
            removeZone(this.editor, panel);
        }
        this.panels.clear();
        for (const [key, panel] of next) {
            this.panels.set(key, panel);
        }
    }

    /** Run a control's action only while its panel is still committed. */
    protected ifCurrent(panel: P, action: () => void): void {
        if (this.panels.get(panel.def.key) === panel) {
            action();
        }
    }

    protected renderAll(): void {
        for (const panel of this.panels.values()) {
            this.render(panel);
        }
    }
}
