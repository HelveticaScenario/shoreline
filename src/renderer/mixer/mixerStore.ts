import { useSyncExternalStore } from 'react';
import type { VuMeterDef, VuMeterGhost } from '../../shared/dsl/vuMeterTypes';
import type { VideoBlend } from '@modular/core';
import type { VideoLevel, VideoStripDef } from '../../shared/video/videoMix';

/** The strips of one patch's mixers. No two share a key. */
export interface PatchStrips {
    /** The audio mixer's, in the order the patch declares them. */
    outputs: VuMeterDef[];
    /** The video mixer's, in line order, then its Main. */
    videoStrips: VideoStripDef[];
}

export type MixerStrip = VuMeterDef | VideoStripDef;

/** Every strip of a patch, in the order the anchors on their labels follow. */
export const allStrips = ({
    outputs,
    videoStrips,
}: PatchStrips): MixerStrip[] => [...outputs, ...videoStrips];

/** The code-side values of a strip's controls that differ from what plays. */
export interface MixerGhost
    extends VuMeterGhost, Partial<Record<VideoLevel, number>> {
    blend?: VideoBlend;
}

/** The strips of the running patch, and what the mixers show of them. */
export interface MixerSnapshot extends PatchStrips {
    /** Code-side control values diverging from the running patch after
     *  code-only (Ctrl/Cmd) edits, by strip key. */
    ghosts: ReadonlyMap<string, MixerGhost>;
    /** The groups whose members are hidden, by key. They outlive the panel,
     *  which unmounts with its tab, and every patch update. */
    folded: ReadonlySet<string>;
    /** Whether each track is heard or shown, by key, as the engine decides
     *  from every track's mute and solo. One it has not reported on is
     *  taken to be. */
    gates: ReadonlyMap<string, boolean>;
}

/**
 * The state of the sound and the video mixer. Gesture handlers and the meter
 * loop read it synchronously, so a change is visible to a redraw or a second
 * gesture in the same tick; React subscribes through {@link useMixerSnapshot}.
 */
export class MixerStore {
    private snapshot: MixerSnapshot = {
        folded: new Set(),
        gates: new Map(),
        ghosts: new Map(),
        outputs: [],
        videoStrips: [],
    };
    /** Counts the commits, so gates the engine reported for an earlier
     *  patch are dropped. */
    private commits = 0;
    private readonly listeners = new Set<() => void>();
    /** Counts the plain mute and solo clicks, which change what plays at once. */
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

    videoStrip(key: string): VideoStripDef | undefined {
        return this.snapshot.videoStrips.find((s) => s.key === key);
    }

    get strips(): MixerStrip[] {
        return allStrips(this.snapshot);
    }

    /** The strip of the track named `key`, of sound or of picture. */
    strip(key: string): MixerStrip | undefined {
        return this.strips.find((strip) => strip.key === key);
    }

    ghost(key: string): MixerGhost | undefined {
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
        const output = this.output(key);
        const next = output && update(output);
        if (next && next !== output) {
            this.setOutputs(
                this.outputs.map((each) => (each === output ? next : each)),
            );
        }
    }

    /** `updateOutput` for the strip named `key` of the video mixer. */
    updateVideoStrip(
        key: string,
        update: (strip: VideoStripDef) => VideoStripDef,
    ): void {
        const strip = this.videoStrip(key);
        const next = strip && update(strip);
        if (next && next !== strip) {
            this.set({
                ...this.snapshot,
                videoStrips: this.snapshot.videoStrips.map((each) =>
                    each === strip ? next : each,
                ),
            });
        }
    }

    /** Show the mute or solo of the track named `key`, of either mixer, as
     *  `value`. */
    setTrackState(key: string, prop: 'mute' | 'solo', value: boolean): void {
        const withState = <S extends MixerStrip>(strip: S): S =>
            strip.key === key ? { ...strip, [prop]: value } : strip;
        this.set({
            ...this.snapshot,
            outputs: this.snapshot.outputs.map(withState),
            videoStrips: this.snapshot.videoStrips.map(withState),
        });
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
     * Show an applied patch's strips. The patch was compiled from the source,
     * so what plays and the code agree and every ghost drops. Each track's
     * mute or solo clicked after `clickMark` keeps the value it shows: the
     * patch was compiled before the click. `gates` are the engine's for the
     * patch. Returns whether any track kept a clicked mute or solo.
     */
    commit(
        { outputs, videoStrips }: PatchStrips,
        clickMark: number | null = null,
        gates: Readonly<Record<string, boolean>> = {},
    ): boolean {
        this.commits++;
        const clickedSince = (key: string, prop: 'mute' | 'solo') =>
            clickMark !== null &&
            (this.lastTrackClick.get(`${key}:${prop}`) ?? 0) > clickMark;
        let kept = false;
        const withClicks = <S extends MixerStrip>(strip: S): S => {
            const keepMute = clickedSince(strip.key, 'mute');
            const keepSolo = clickedSince(strip.key, 'solo');
            const shown =
                keepMute || keepSolo ? this.strip(strip.key) : undefined;
            if (!shown) {
                return strip;
            }
            kept = true;
            return {
                ...strip,
                mute: keepMute ? shown.mute : strip.mute,
                solo: keepSolo ? shown.solo : strip.solo,
            };
        };
        this.set({
            ...this.snapshot,
            gates: new Map(Object.entries(gates)),
            ghosts:
                this.snapshot.ghosts.size === 0
                    ? this.snapshot.ghosts
                    : new Map(),
            outputs: outputs.map(withClicks),
            videoStrips: videoStrips.map(withClicks),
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

    /** Set or clear (`value` undefined) one ghost property of a strip. */
    setGhostProp<P extends keyof MixerGhost>(
        key: string,
        prop: P,
        value: MixerGhost[P] | undefined,
    ): void {
        const prev = this.snapshot.ghosts;
        if (value === undefined && prev.get(key)?.[prop] === undefined) {
            return;
        }
        const entry: MixerGhost = { ...prev.get(key) };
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
