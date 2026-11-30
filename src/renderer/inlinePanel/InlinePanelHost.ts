/**
 * The editor-facing half of an inline panel controller: the panels of the
 * committed patch run, their view zones, live-state polling while a shown
 * panel needs it, and the edit sequence that orders panel changes against
 * queued patch runs.
 */
import type { editor } from 'monaco-editor';

import type { CodeStyle } from '../dsl/listEdits';
import { type WritablePanel, cancelTimers } from './codeWriter';
import { LivePoller } from './livePoller';
import {
    type PanelDef,
    type PanelSetup,
    disposeAnchors,
    previousModuleId,
} from './panelSetup';
import { type ZoneStyle, removeZone, sizeZones, syncZones } from './zoneHost';

export interface HostedPanel extends WritablePanel {
    def: PanelDef;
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
    S extends PanelSetup<P['def'], unknown>,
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

    /** Write a panel's pending code now and close its undo step. */
    protected abstract flushPanel(panel: P): void;

    /** A panel for a def no committed panel carries over to. */
    protected abstract newPanel(def: P['def']): P;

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

    /** Flush every panel, stop polling, and drop every zone and anchor. */
    dispose(): void {
        this.settlePanels();
        this.livePoller.setActive(false);
        this.attachEditor(null);
        this.panels.clear();
        disposeAnchors(this.setup);
        this.setup = null;
    }

    private settlePanels(): void {
        for (const panel of this.panels.values()) {
            this.flushPanel(panel);
            cancelTimers(panel);
        }
    }

    /**
     * Make `setup` the live panel set (its patch run has applied). Each def's
     * panel carries over from the previous run's panel for the same engine
     * instance, or is new, and `reconcile` fits it to the def's params.
     */
    protected commitPanels(
        setup: S,
        reconcile: (
            panel: P,
            def: S['defs'][number],
            index: number,
            params: NonNullable<ReturnType<S['params']['get']>>,
        ) => void,
    ): void {
        this.settlePanels();
        if (this.setup && this.setup !== setup) {
            disposeAnchors(this.setup);
        }
        this.setup = setup;
        const previous = new Map(
            [...this.panels.values()].map((p) => [p.def.moduleId, p]),
        );
        const next = new Map<string, P>();
        setup.defs.forEach((def, index) => {
            const params = setup.params.get(def.moduleId);
            if (!params) {
                return;
            }
            const prevId = previousModuleId(setup, def.moduleId);
            const prev = prevId === null ? undefined : previous.get(prevId);
            if (prevId !== null) {
                previous.delete(prevId);
            }
            const panel = prev ?? this.newPanel(def);
            reconcile(
                panel,
                def,
                index,
                params as NonNullable<ReturnType<S['params']['get']>>,
            );
            next.set(def.key, panel);
        });
        this.replacePanels(next, previous.values());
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
    private replacePanels(next: Map<string, P>, stale: Iterable<P>): void {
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
