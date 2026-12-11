/**
 * The editor-facing half of an inline panel controller: the panels of the
 * committed patch run, their view zones, and live-state polling while a
 * shown panel needs it.
 */
import type { editor } from 'monaco-editor';

import type { CodeStyle } from '@shoreline/lang';
import {
    cancelFrames,
    type PanelContext,
    type PanelWriter,
    type WritablePanel,
} from './codeWriter';
import type { SetModuleParam } from '../electronAPI';
import { LivePoller } from './livePoller';
import {
    type PanelSetup,
    createPanelSetup,
    disposeAnchors,
    previousModuleId,
    withList,
} from './panelSetup';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { type ZoneStyle, removeZone, sizeZones, syncZones } from './zoneHost';

export interface InlinePanelHostDeps {
    setModuleParam: SetModuleParam;
    getModuleStates: () => Promise<Record<string, unknown>>;
    /** The engine's params of the given modules, edits included. */
    getModuleParams: (moduleIds: string[]) => Promise<Record<string, object>>;
}

/** What sets one kind of panel apart. */
interface HostedKind<P extends WritablePanel> {
    zone: ZoneStyle;
    writer: Pick<PanelWriter<P, never>, 'flush' | 'sendPendingEngine'>;
    /** The param that holds the panel's list. */
    listKey: keyof P['params'];
    defsOf(result: DSLExecuteResult): P['def'][] | undefined;
}

export abstract class InlinePanelHost<
    P extends WritablePanel,
> implements PanelContext<P> {
    protected readonly panels = new Map<string, P>();
    /** The setup a commit is fetching the engine's params for. */
    private committing: PanelSetup<P> | null = null;
    /** Counts every edit sent, so a commit can tell its read missed one. */
    private editsSent = 0;
    private editorSubs: { dispose(): void }[] = [];
    private readonly livePoller: LivePoller;
    editor: editor.IStandaloneCodeEditor | null = null;
    setup: PanelSetup<P> | null = null;
    codeStyle: CodeStyle | null = null;

    constructor(
        private readonly hostDeps: InlinePanelHostDeps,
        private readonly kind: HostedKind<P>,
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

    /** A panel for a def no committed panel carries over to. */
    protected abstract newPanel(def: P['def']): P;

    get setModuleParam(): SetModuleParam {
        return (...args) => {
            this.editsSent++;
            return this.hostDeps.setModuleParam(...args);
        };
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
        this.committing = null;
        this.settlePanels();
        this.livePoller.setActive(false);
        this.attachEditor(null);
        this.panels.clear();
        disposeAnchors(this.setup);
        this.setup = null;
    }

    private settlePanels(): void {
        for (const panel of this.panels.values()) {
            this.kind.writer.flush(this, panel, true);
            this.kind.writer.sendPendingEngine(this, panel);
            cancelFrames(panel);
        }
    }

    /** Build the panels of a submitted patch run, to commit when it applies. */
    stage(
        result: DSLExecuteResult,
        editorInstance: editor.IStandaloneCodeEditor | null,
    ): PanelSetup<P> {
        return createPanelSetup<P>(
            result,
            this.kind.defsOf(result) ?? [],
            editorInstance,
            this.kind.listKey,
        );
    }

    /**
     * Make `setup` the live panel set (its patch run has applied). Each def's
     * panel carries over from the previous run's panel for the same engine
     * instance, or is new, and `reconcile` fits it to its module's params as
     * the engine has them: the run's, with every edit made since it was
     * submitted. A newer commit started meanwhile supersedes this one.
     */
    protected async commitPanels(
        setup: PanelSetup<P>,
        reconcile: (
            panel: P,
            def: P['def'],
            index: number,
            params: P['params'],
        ) => void,
    ): Promise<void> {
        this.committing = setup;
        this.settlePanels();
        let engineParams: Record<string, object> = {};
        if (setup.defs.length > 0) {
            // The engine answers after every edit sent before the read, so read
            // again until none was sent while waiting.
            for (;;) {
                const sent = this.editsSent;
                engineParams = await this.hostDeps
                    .getModuleParams(setup.defs.map((def) => def.moduleId))
                    .catch(() => ({}) as Record<string, object>);
                if (this.committing !== setup) {
                    disposeAnchors(setup);
                    return;
                }
                this.settlePanels();
                if (this.editsSent === sent) {
                    break;
                }
            }
        }
        this.committing = null;
        if (this.setup && this.setup !== setup) {
            disposeAnchors(this.setup);
        }
        this.setup = setup;
        const previous = new Map(
            [...this.panels.values()].map((p) => [p.def.moduleId, p]),
        );
        const next = new Map<string, P>();
        setup.defs.forEach((def, index) => {
            const engine = engineParams[def.moduleId] as
                P['params'] | undefined;
            const params = engine
                ? withList(engine, this.kind.listKey)
                : setup.params.get(def.moduleId);
            if (!params) {
                return;
            }
            const prevId = previousModuleId(setup, def.moduleId);
            const prev = prevId === null ? undefined : previous.get(prevId);
            if (prevId !== null) {
                previous.delete(prevId);
            }
            const panel = prev ?? this.newPanel(def);
            reconcile(panel, def, index, params);
            panel.engineParams = structuredClone(engine ?? panel.params);
            next.set(def.key, panel);
        });
        this.replacePanels(next, previous.values());
        this.syncZones();
        this.updateLivePolling();
        this.renderAll();
    }

    private syncZones(): void {
        if (!this.editor) {
            return;
        }
        const added = syncZones(
            this.editor,
            this.setup,
            this.panels.values(),
            this.kind.zone,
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

    /** Change what a panel shows, while it is still committed. */
    protected show(panel: P, changes: Partial<P>): void {
        this.ifCurrent(panel, () => {
            Object.assign(panel, changes);
            this.render(panel);
        });
    }

    protected renderAll(): void {
        for (const panel of this.panels.values()) {
            this.render(panel);
        }
    }
}
