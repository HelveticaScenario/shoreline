import { useSyncExternalStore } from 'react';
import type { VuMeterDef, VuMeterGhost } from '../../shared/dsl/vuMeterTypes';

export interface MixerSnapshot {
    /** The running patch's meters, in the order the patch declares them. */
    outputs: VuMeterDef[];
    /** Code-side control values diverging from the running audio after
     *  code-only (Ctrl/Cmd) edits, keyed by meter key. */
    ghosts: ReadonlyMap<string, VuMeterGhost>;
    /** The groups whose members are hidden, by key. They outlive the panel,
     *  which unmounts with its tab, and every patch update. */
    folded: ReadonlySet<string>;
}

/**
 * The mixer's state. Gesture handlers and the meter loop read it
 * synchronously, so a change is visible to a redraw or a second gesture in
 * the same tick; React subscribes through {@link useMixerSnapshot}.
 */
export class MixerStore {
    private snapshot: MixerSnapshot = {
        folded: new Set(),
        ghosts: new Map(),
        outputs: [],
    };
    private readonly listeners = new Set<() => void>();
    /** Counts the plain mute and solo clicks, which change the audio at once. */
    private trackClicks = 0;
    /** The value of `trackClicks` at each track's latest plain mute or solo
     *  click, by key. */
    private readonly lastTrackClick = new Map<string, number>();

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    readonly getSnapshot = (): MixerSnapshot => this.snapshot;

    get outputs(): VuMeterDef[] {
        return this.snapshot.outputs;
    }

    output(key: string): VuMeterDef | undefined {
        return this.snapshot.outputs.find((o) => o.key === key);
    }

    ghost(key: string): VuMeterGhost | undefined {
        return this.snapshot.ghosts.get(key);
    }

    setOutputs(outputs: VuMeterDef[]): void {
        this.set({ ...this.snapshot, outputs });
    }

    /** Replace the output named `key` with `update` of it. Subscribers hear
     *  of it only when `update` returns another object. */
    updateOutput(
        key: string,
        update: (output: VuMeterDef) => VuMeterDef,
    ): void {
        let changed = false;
        const outputs = this.snapshot.outputs.map((o) => {
            if (o.key !== key) {
                return o;
            }
            const next = update(o);
            changed ||= next !== o;
            return next;
        });
        if (changed) {
            this.setOutputs(outputs);
        }
    }

    /** Record a plain mute or solo click on track `key`. */
    markTrackClick(key: string): void {
        this.lastTrackClick.set(key, ++this.trackClicks);
    }

    /** The number of plain mute and solo clicks so far, to pass to `commit`
     *  as `clickMark`. */
    get trackClickMark(): number {
        return this.trackClicks;
    }

    /**
     * Show an applied patch's meters. The patch was compiled from the source,
     * so audio and code agree and every ghost drops. A track clicked after
     * `clickMark` keeps the mute and solo it shows: the patch was compiled
     * before the click, and the engine applies the click's gate edits again
     * on top of it.
     */
    commit(outputs: VuMeterDef[], clickMark: number | null = null): void {
        const clickedSince = (key: string) =>
            clickMark !== null &&
            (this.lastTrackClick.get(key) ?? 0) > clickMark;
        this.set({
            ...this.snapshot,
            ghosts:
                this.snapshot.ghosts.size === 0
                    ? this.snapshot.ghosts
                    : new Map(),
            outputs: outputs.map((o) => {
                const shown = clickedSince(o.key) ? this.output(o.key) : null;
                return shown ? { ...o, mute: shown.mute, solo: shown.solo } : o;
            }),
        });
    }

    /** Hide or show the members of the group named `key`. */
    toggleFold(key: string): void {
        const folded = new Set(this.snapshot.folded);
        if (!folded.delete(key)) {
            folded.add(key);
        }
        this.set({ ...this.snapshot, folded });
    }

    /** Set or clear (`value` undefined) one ghost property of a meter. */
    setGhostProp<P extends keyof VuMeterGhost>(
        key: string,
        prop: P,
        value: VuMeterGhost[P] | undefined,
    ): void {
        const prev = this.snapshot.ghosts;
        if (value === undefined && prev.get(key)?.[prop] === undefined) {
            return;
        }
        const entry: VuMeterGhost = { ...prev.get(key) };
        if (value === undefined) {
            delete entry[prop];
        } else {
            entry[prop] = value;
        }
        const ghosts = new Map(prev);
        if (Object.keys(entry).length === 0) {
            ghosts.delete(key);
        } else {
            ghosts.set(key, entry);
        }
        this.set({ ...this.snapshot, ghosts });
    }

    private set(snapshot: MixerSnapshot): void {
        this.snapshot = snapshot;
        for (const listener of this.listeners) {
            listener();
        }
    }
}

export function useMixerSnapshot(store: MixerStore): MixerSnapshot {
    return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
