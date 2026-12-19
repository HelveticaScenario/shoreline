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
    /** Whether each track is heard, by key, as the engine gates it from every
     *  track's mute and solo. A track it has not reported is heard. */
    gates: ReadonlyMap<string, boolean>;
}

/**
 * The mixer's state. Gesture handlers and the meter loop read it
 * synchronously, so a change is visible to a redraw or a second gesture in
 * the same tick; React subscribes through {@link useMixerSnapshot}.
 */
export class MixerStore {
    private snapshot: MixerSnapshot = {
        folded: new Set(),
        gates: new Map(),
        ghosts: new Map(),
        outputs: [],
    };
    /** Counts the commits, so gates the engine reported for an earlier
     *  patch are dropped. */
    private commits = 0;
    private readonly listeners = new Set<() => void>();
    /** Counts the plain mute and solo clicks, which change the audio at once. */
    private trackClicks = 0;
    /** The value of `trackClicks` at each track control's latest plain mute or
     *  solo click, keyed `<trackKey>:<prop>`. */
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

    /** The number of commits so far, to pass to `setGates`. */
    get commitCount(): number {
        return this.commits;
    }

    /** Show the engine's `gates`, read when the commit count was
     *  `commitCount`; ignored once another patch has been committed. */
    setGates(
        gates: Readonly<Record<string, boolean>>,
        commitCount: number,
    ): void {
        if (commitCount !== this.commits) {
            return;
        }
        this.set({ ...this.snapshot, gates: new Map(Object.entries(gates)) });
    }

    /** Record a plain mute or solo click on track `key`. */
    markTrackClick(key: string, prop: 'mute' | 'solo'): void {
        this.lastTrackClick.set(`${key}:${prop}`, ++this.trackClicks);
    }

    /** The number of plain mute and solo clicks so far, to pass to `commit`
     *  as `clickMark`. */
    get trackClickMark(): number {
        return this.trackClicks;
    }

    /**
     * Show an applied patch's meters. The patch was compiled from the source,
     * so audio and code agree and every ghost drops. Each track's mute or solo
     * clicked after `clickMark` keeps the value it shows: the patch was
     * compiled before the click. `gates` are the engine's for the patch.
     * Returns whether any track kept a clicked mute or solo.
     */
    commit(
        outputs: VuMeterDef[],
        clickMark: number | null = null,
        gates: Readonly<Record<string, boolean>> = {},
    ): boolean {
        this.commits++;
        const clickedSince = (key: string, prop: 'mute' | 'solo') =>
            clickMark !== null &&
            (this.lastTrackClick.get(`${key}:${prop}`) ?? 0) > clickMark;
        let kept = false;
        this.set({
            ...this.snapshot,
            gates: new Map(Object.entries(gates)),
            ghosts:
                this.snapshot.ghosts.size === 0
                    ? this.snapshot.ghosts
                    : new Map(),
            outputs: outputs.map((o) => {
                const keepMute = clickedSince(o.key, 'mute');
                const keepSolo = clickedSince(o.key, 'solo');
                if (!keepMute && !keepSolo) {
                    return o;
                }
                const shown = this.output(o.key);
                if (!shown) {
                    return o;
                }
                kept = true;
                return {
                    ...o,
                    mute: keepMute ? shown.mute : o.mute,
                    solo: keepSolo ? shown.solo : o.solo,
                };
            }),
        });
        return kept;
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
