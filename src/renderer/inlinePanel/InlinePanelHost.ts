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
import { endLineOf } from '../app/modelAnchors';
import type {
    BlockPicture,
    InlineBlock,
    InlineBlockSource,
} from '../performance/inlineBlocks';
import { FrameFeed } from '../video/frameFeed';
import { isInMultiplayerSession } from '../session/sessionBridge';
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
    setModuleParam: typeof window.electronAPI.synthesizer.setModuleParam;
    getModuleStates: () => Promise<Record<string, unknown>>;
    /** The params the engine holds for the given modules, with every
     *  single-module edit applied. */
    getModuleParams: (moduleIds: string[]) => Promise<Record<string, object>>;
}

/** What sets one kind of panel apart. */
interface HostedKind<P extends WritablePanel> {
    zone: ZoneStyle;
    writer: Pick<
        PanelWriter<P, never>,
        'discardPending' | 'flush' | 'sendEngineNow' | 'sendPendingEngine'
    >;
    /** The param that holds the panel's list. */
    listKey: keyof P['params'];
    defsOf(result: DSLExecuteResult): P['def'][] | undefined;
}

export abstract class InlinePanelHost<P extends WritablePanel>
    implements PanelContext<P>, InlineBlockSource
{
    private readonly blockChanges = new FrameFeed<void>();
    /** Whether the performance view shows the panels. */
    private watched = false;
    protected readonly panels = new Map<string, P>();
    /** The setup a commit is fetching the engine's params for. */
    private committing: PanelSetup<P> | null = null;
    /** Setups whose commits a newer commit superseded since `panels` was
     *  committed, oldest first. Each one's module id renames are relative to
     *  the one before, so a panel follows its module through all of them. */
    private superseded: PanelSetup<P>[] = [];
    /** The number of edits sent so far, so a commit can tell that an edit
     *  was sent while it waited for the engine's params. */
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

    /** Render a panel's current state into its zone, if it has one. */
    protected abstract renderZone(panel: P): void;

    /** What the performance view shows of a panel. */
    protected abstract picture(panel: P): BlockPicture;

    render(panel: P): void {
        this.blocksChanged();
        this.renderZone(panel);
    }

    readonly onBlocksChange = this.blockChanges.subscribe;

    protected blocksChanged(): void {
        this.blockChanges.publish();
    }

    blocksIn(model: editor.ITextModel): InlineBlock[] {
        const { setup } = this;
        if (setup?.model !== model) {
            return [];
        }
        return [...this.panels.values()].flatMap((panel) => {
            const line = endLineOf(setup.decorations, panel.index);
            return line === null
                ? []
                : [{ ...this.picture(panel), line: line - 1 }];
        });
    }

    setWatched(watched: boolean): void {
        this.watched = watched;
        this.updateLivePolling();
    }

    /** Whether the editor or the performance view shows the panel. */
    protected isShown(panel: P): boolean {
        return panel.zone !== null || this.watched;
    }

    /** A panel for a def no committed panel carries over to. */
    protected abstract newPanel(def: P['def']): P;

    get setModuleParam(): SetModuleParam {
        return (...args) => {
            this.editsSent++;
            return this.hostDeps.setModuleParam(
                this.setup?.sourceId ?? null,
                ...args,
            );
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
        this.superseded = [];
        this.settlePanels();
        this.livePoller.setActive(false);
        this.attachEditor(null);
        this.panels.clear();
        disposeAnchors(this.setup);
        this.setup = null;
    }

    /** Flush pending panel code writes into the editor before reading source. */
    flushCode(): void {
        for (const panel of this.panels.values()) {
            this.kind.writer.flush(this, panel, true);
        }
    }

    /** Discard interrupted local drag state without broadcasting on incoming synced runs. */
    discardPending(): void {
        for (const panel of this.panels.values()) {
            this.kind.writer.discardPending(panel);
            cancelFrames(panel);
        }
    }

    /** Apply live module params received from a remote multiplayer peer. */
    applyRemoteParams(
        panelIndex: number,
        nextParams: Record<string, unknown>,
    ): void {
        const sanitized = this.sanitizeRemoteParams(nextParams);
        if (!sanitized) {
            return;
        }
        for (const panel of this.panels.values()) {
            if (panel.index !== panelIndex) {
                continue;
            }
            Object.assign(panel.params, structuredClone(sanitized));
            this.onRemoteParamsApplied(panel);
            this.kind.writer.sendEngineNow(this, panel);
            this.render(panel);
            return;
        }
    }

    /** Extract only valid, known remote param fields; return null to drop malformed payloads. */
    protected sanitizeRemoteParams(
        _nextParams: Record<string, unknown>,
    ): Record<string, unknown> | null {
        return null;
    }

    protected onRemoteParamsApplied(_panel: P): void {}

    private settlePanels(): void {
        const inSession = isInMultiplayerSession();
        for (const panel of this.panels.values()) {
            if (inSession) {
                this.kind.writer.discardPending(panel);
            } else {
                this.kind.writer.flush(this, panel, true);
            }
            this.kind.writer.sendPendingEngine(this, panel);
            cancelFrames(panel);
        }
    }

    /** Build the panels of a submitted patch run, to commit when it applies. */
    stage(
        result: DSLExecuteResult,
        editorInstance: editor.IStandaloneCodeEditor | null,
        sourceId: string | null,
    ): PanelSetup<P> {
        return createPanelSetup<P>(
            result,
            this.kind.defsOf(result) ?? [],
            editorInstance,
            this.kind.listKey,
            sourceId,
        );
    }

    /**
     * Make `setup` the live panel set (its patch run has applied). Each def's
     * panel carries over from the committed panel of the same engine
     * instance, or is new, and `reconcile` fits it to its module's params as
     * the engine holds them: the run's params with every edit made since the
     * run was submitted applied on top. A commit started before this one
     * finishes reading those params supersedes it.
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
        if (this.committing) {
            this.superseded.push(this.committing);
        }
        this.committing = setup;
        this.settlePanels();
        let engineParams: Record<string, object> = {};
        if (setup.defs.length > 0) {
            // Pending panel edits are sent first, so the read includes them.
            // The engine answers after every edit sent before the read, so a
            // panel edit sent while waiting means reading again.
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
        const renames = [setup, ...this.superseded.reverse()];
        this.superseded = [];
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
            const prevId = renames.reduce<string | null>(
                (id, renamed) =>
                    id === null ? null : previousModuleId(renamed, id),
                def.moduleId,
            );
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
                (p) => this.isShown(p) && this.wantsLive(p),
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
        this.blocksChanged();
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
