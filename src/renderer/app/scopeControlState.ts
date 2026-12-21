import type { ScopeActiveMode } from '@modular/core';
import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import { statsToTimebase } from './scopeScale';

/** Which pane a split scope's shared trigger comes from, seen from one pane. */
export type ScopeTriggerRole = 'self' | 'source' | 'follower';

export interface ScopeControlSnapshot {
    timebase: ScopeTimebase;
    range: [number, number];
    mode: ScopeActiveMode;
    triggerRole: ScopeTriggerRole;
    /** Lane every pane triggers from, or null when each triggers itself. */
    triggerSource: string | null;
    chordName: string | null;
}

const DEFAULT_TIMEBASE: ScopeTimebase = 500;

/**
 * What a scope's controls show. The frame loop writes it on every engine
 * frame, so it tells its listeners only when a value changes.
 */
export class ScopeControlState {
    private snapshot: ScopeControlSnapshot;
    private readonly listeners = new Set<() => void>();
    private timebaseSettled = false;
    private rangeSettled = false;

    constructor(
        timebase: ScopeTimebase | undefined,
        range: [number, number],
        rangeExplicit: boolean,
        triggerSource: string | null = null,
    ) {
        this.snapshot = {
            chordName: null,
            mode: 'roll',
            range,
            timebase: DEFAULT_TIMEBASE,
            triggerRole: 'self',
            triggerSource,
        };
        this.reset(timebase, range, rangeExplicit);
    }

    readonly getSnapshot = (): ScopeControlSnapshot => this.snapshot;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    private set<K extends keyof ScopeControlSnapshot>(
        key: K,
        value: ScopeControlSnapshot[K],
    ): void {
        if (this.snapshot[key] === value) {
            return;
        }
        this.snapshot = { ...this.snapshot, [key]: value };
        for (const listener of this.listeners) {
            listener();
        }
    }

    /**
     * Show the configured timebase and range. Unconfigured ones follow the
     * engine's stats and the default range until set.
     */
    reset(
        timebase: ScopeTimebase | undefined,
        range: [number, number],
        rangeExplicit: boolean,
    ): void {
        this.setTimebase(timebase ?? DEFAULT_TIMEBASE);
        this.timebaseSettled = timebase !== undefined;
        this.setRange(range);
        this.rangeSettled = rangeExplicit;
    }

    setTimebase(timebase: ScopeTimebase): void {
        this.timebaseSettled = true;
        this.set('timebase', timebase);
    }

    syncTimebaseFromStats(msPerFrame: number, label: string | null): void {
        if (this.timebaseSettled) {
            return;
        }
        const timebase = statsToTimebase(msPerFrame, label);
        if (timebase !== null) {
            this.setTimebase(timebase);
        }
    }

    setRange(range: [number, number]): void {
        this.rangeSettled = true;
        const [lo, hi] = this.snapshot.range;
        if (lo !== range[0] || hi !== range[1]) {
            this.set('range', [range[0], range[1]]);
        }
    }

    syncRangeFromDefault(range: [number, number]): void {
        if (!this.rangeSettled) {
            this.setRange(range);
        }
    }

    setMode(mode: ScopeActiveMode): void {
        this.set('mode', mode);
    }

    setTriggerRole(role: ScopeTriggerRole): void {
        this.set('triggerRole', role);
    }

    setTriggerSource(laneKey: string | null): void {
        this.set('triggerSource', laneKey);
    }

    setChordName(chordName: string | null): void {
        this.set('chordName', chordName);
    }
}
