import type { ScopeActiveMode } from '@modular/core';
import type { ScopeTimebase } from '../../shared/dsl/scopeConstants';
import { isPresetRange, isPresetTimebase, statsToTimebase } from './scopeScale';

/** Which pane a split scope's shared trigger comes from, seen from one pane. */
export type ScopeTriggerRole = 'self' | 'source' | 'follower';

/** The role of a pane that draws `laneKeys` in a scope whose panes trigger from
 *  `source`, or each from itself when it is null. */
export function triggerRoleOf(
    source: string | null,
    laneKeys: readonly string[],
    isSplit: boolean,
): ScopeTriggerRole {
    // An overlaid scope draws every lane in its one pane, which shows its
    // trigger whichever lane that is.
    if (source === null || !isSplit || laneKeys.length !== 1) return 'self';
    return laneKeys[0] === source ? 'source' : 'follower';
}

/** Whether a pane marks its trigger level. */
export const showsTriggerLevel = (
    mode: ScopeActiveMode,
    role: ScopeTriggerRole,
): boolean => mode !== 'roll' && role !== 'follower';

/** Whether the scope captures one frame and holds it. */
export const isSingleShot = (mode: ScopeActiveMode): boolean =>
    mode === 'arm' || mode === 'single';

const TRIGGERED_LABEL: Record<ScopeTriggerRole, string> = {
    follower: 'SYNC',
    self: 'TRIG',
    source: 'SRC',
};

export function modeLabel(
    mode: ScopeActiveMode,
    role: ScopeTriggerRole,
): string {
    switch (mode) {
        case 'single':
            return 'HELD';
        case 'arm':
        case 'wait':
            return 'WAIT';
        case 'trig':
            return TRIGGERED_LABEL[role];
        default:
            return 'ROLL';
    }
}

export function modeVariant(mode: ScopeActiveMode, role: ScopeTriggerRole) {
    if (mode === 'roll' || (mode === 'trig' && role === 'follower')) {
        return 'secondary';
    }
    const waiting = mode === 'arm' || mode === 'wait';
    return waiting || (mode === 'trig' && role === 'source')
        ? 'warning'
        : 'primary-soft';
}

export interface ScopeControlSnapshot {
    timebase: ScopeTimebase;
    range: [number, number];
    /** The last shown timebase and range that are no preset, kept in the menus. */
    customTimebase: ScopeTimebase | null;
    customRange: [number, number] | null;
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

    constructor(timebase: ScopeTimebase | undefined, range: [number, number]) {
        this.snapshot = {
            chordName: null,
            customRange: null,
            customTimebase: null,
            mode: 'roll',
            range,
            timebase: DEFAULT_TIMEBASE,
            triggerRole: 'self',
            triggerSource: null,
        };
        this.reset(timebase, range);
    }

    readonly getSnapshot = (): ScopeControlSnapshot => this.snapshot;

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    };

    private set(changes: Partial<ScopeControlSnapshot>): void {
        const next = { ...this.snapshot, ...changes };
        const keys = Object.keys(changes) as (keyof ScopeControlSnapshot)[];
        if (keys.every((key) => next[key] === this.snapshot[key])) {
            return;
        }
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener();
        }
    }

    /**
     * Show the configured timebase and range. An unconfigured timebase follows
     * the engine's stats until set.
     */
    reset(timebase: ScopeTimebase | undefined, range: [number, number]): void {
        this.set({ customRange: null, customTimebase: null });
        this.setTimebase(timebase ?? DEFAULT_TIMEBASE);
        this.timebaseSettled = timebase !== undefined;
        this.setRange(range);
    }

    setTimebase(timebase: ScopeTimebase): void {
        this.timebaseSettled = true;
        this.set(
            isPresetTimebase(timebase)
                ? { timebase }
                : { customTimebase: timebase, timebase },
        );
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
        const shown = this.snapshot.range;
        const next: [number, number] =
            shown[0] === range[0] && shown[1] === range[1]
                ? shown
                : [range[0], range[1]];
        this.set(
            isPresetRange(next)
                ? { range: next }
                : { customRange: next, range: next },
        );
    }

    setMode(mode: ScopeActiveMode): void {
        this.set({ mode });
    }

    setTriggerRole(role: ScopeTriggerRole): void {
        this.set({ triggerRole: role });
    }

    setTriggerSource(laneKey: string | null): void {
        this.set({ triggerSource: laneKey });
    }

    setChordName(chordName: string | null): void {
        this.set({ chordName });
    }
}
