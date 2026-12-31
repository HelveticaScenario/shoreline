/**
 * A peer's running patch and audio engine, standing in for an evaluated
 * patch: the controls it plays and every engine call made on it.
 */
import type { VideoStripEdit } from '@modular/core';
import type { ButtonDefinition } from '../../../shared/dsl/buttonTypes';
import type { SliderDefinition } from '../../../shared/dsl/sliderTypes';
import type { RunningPatchUi } from '../../app/patchUi';

export interface EngineCall {
    moduleId: string;
    type: string;
    ops: unknown;
}

export class RunningPatchStub {
    /** The patch the panel binds to, or null when the peer runs none. */
    ui: RunningPatchUi | null = null;
    /** Every `setModuleParam` call, oldest first. */
    readonly params: EngineCall[] = [];
    /** Each track's mute and solo as the engine holds them, by key. */
    readonly muteSolo = new Map<string, { mute: boolean; solo: boolean }>();
    /** Every `setVideoStrip` call, oldest first. */
    readonly videoMoves: {
        key: string | null;
        edit: VideoStripEdit;
        rampSeconds?: number;
    }[] = [];
    private readonly listeners = new Set<() => void>();

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    readonly getSnapshot = (): RunningPatchUi | null => this.ui;

    /** Run a patch built from buffer `sourceId` with these controls. */
    show(
        sourceId: string,
        sliders: SliderDefinition[],
        buttons: ButtonDefinition[],
    ): void {
        this.set({
            buttonDefs: buttons,
            controlAnchors: null,
            scopeDecorations: null,
            scopeViews: [],
            sliderDefs: sliders,
            sourceId,
            stepLocations: null,
            videoPreviews: { decorations: null, zones: [] },
        });
    }

    readonly setModuleParam = async (
        moduleId: string,
        type: string,
        ops: unknown,
    ): Promise<void> => {
        this.params.push({ moduleId, ops, type });
    };

    readonly setVideoStrip = async (
        key: string | null,
        edit: VideoStripEdit,
        rampSeconds?: number,
    ): Promise<void> => {
        this.videoMoves.push({ edit, key, rampSeconds });
    };

    /** Applies a track's mute and solo and reports every track heard unless muted or another is soloed. */
    readonly setMixerMuteSolo = async (
        _updateId: number | undefined,
        key: string,
        mute?: boolean,
        solo?: boolean,
    ): Promise<Record<string, boolean>> => {
        const prev = this.muteSolo.get(key) ?? { mute: false, solo: false };
        this.muteSolo.set(key, {
            mute: mute ?? prev.mute,
            solo: solo ?? prev.solo,
        });
        const anySolo = [...this.muteSolo.values()].some((s) => s.solo);
        return Object.fromEntries(
            [...this.muteSolo].map(([k, s]) => [
                k,
                s.solo || (!anySolo && !s.mute),
            ]),
        );
    };

    /** The latest value sent to module `moduleId`, as its ops carry it. */
    lastOps(moduleId: string): unknown {
        return this.params.findLast((c) => c.moduleId === moduleId)?.ops;
    }

    readonly setSliderValue = (moduleId: string, value: number): void =>
        this.update((ui) => ({
            ...ui,
            sliderDefs: ui.sliderDefs.map((s) =>
                s.moduleId === moduleId ? { ...s, value } : s,
            ),
        }));

    readonly setButtonValue = (moduleId: string, value: boolean): void =>
        this.update((ui) => ({
            ...ui,
            buttonDefs: ui.buttonDefs.map((b) =>
                b.moduleId === moduleId ? { ...b, value } : b,
            ),
        }));

    private update(fn: (ui: RunningPatchUi) => RunningPatchUi): void {
        if (this.ui) {
            this.set(fn(this.ui));
        }
    }

    private set(ui: RunningPatchUi): void {
        this.ui = ui;
        for (const listener of this.listeners) {
            listener();
        }
    }
}
