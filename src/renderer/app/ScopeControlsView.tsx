import type { ScopeActiveMode } from '@modular/core';
import { type ReactNode, useSyncExternalStore } from 'react';
import type { ScopeTriggerSource } from '../../shared/dsl/scopeConstants';
import { Button, Select } from '../components/ui';
import type { ScopeControlHandlers } from './scopeChromeDom';
import type {
    ScopeControlSnapshot,
    ScopeControlState,
    ScopeTriggerRole,
} from './scopeControlState';
import {
    RANGE_OPTIONS,
    TIMEBASE_OPTIONS,
    parseTimebaseValue,
    rangeOption,
    timebaseOption,
    withCurrent,
} from './scopeScale';

export interface ScopeTriggerOption {
    laneKey: string;
    label: string;
    spec: ScopeTriggerSource;
}

interface ControlsProps {
    state: ScopeControlState;
    /** Null until the scope's view is registered. */
    getHandlers: () => ScopeControlHandlers | null;
}

type PartProps = Pick<ControlsProps, 'getHandlers'> & {
    snapshot: ScopeControlSnapshot;
};

function useSnapshot(state: ScopeControlState): ScopeControlSnapshot {
    return useSyncExternalStore(state.subscribe, state.getSnapshot);
}

function TimebaseSelect({ snapshot, getHandlers }: PartProps) {
    const current = timebaseOption(snapshot.timebase);
    return (
        <Select
            compact
            className="scope-select scope-overlay-timebase"
            title="Scope timebase"
            value={current.value}
            options={withCurrent(TIMEBASE_OPTIONS, current)}
            onChange={(value) =>
                getHandlers()?.onSelectTimebase(parseTimebaseValue(value))
            }
        />
    );
}

function RangeControls({ snapshot, getHandlers }: PartProps) {
    const current = rangeOption(snapshot.range);
    const { bipolar, magnitude } = current;
    const select = (size: number, isBipolar: boolean) =>
        getHandlers()?.onSelectRange([isBipolar ? -size : 0, size]);
    return (
        <>
            <Select
                compact
                className="scope-select scope-overlay-range"
                title={`Scope voltage range: ${current.label}`}
                value={current.value}
                options={withCurrent(RANGE_OPTIONS, current)}
                onChange={(value) => {
                    if (value !== current.value) {
                        select(Number(value), bipolar);
                    }
                }}
            />
            <Button
                size="xs"
                variant={bipolar ? 'secondary' : 'primary-soft'}
                className="scope-btn scope-overlay-polarity"
                title={
                    bipolar
                        ? 'Bipolar (±V) — click to switch to unipolar (0..+V)'
                        : 'Unipolar (0..+V) — click to switch to bipolar (±V)'
                }
                onClick={() => select(magnitude, !bipolar)}
            >
                {bipolar ? '±' : '+'}
            </Button>
            <Button
                size="xs"
                className="scope-btn scope-overlay-auto"
                title="Auto-scale timebase, voltage range, and trigger mode to the current signal"
                onClick={() => getHandlers()?.onAutoScale()}
            >
                Auto
            </Button>
        </>
    );
}

function SingleButton({ snapshot, getHandlers }: PartProps) {
    if (snapshot.mode === 'roll') {
        return null;
    }
    const active = snapshot.mode === 'arm' || snapshot.mode === 'single';
    return (
        <Button
            size="xs"
            variant={active ? 'warning' : 'secondary'}
            className="scope-btn scope-overlay-single"
            aria-pressed={active}
            title={
                active
                    ? 'Single-shot active — click for continuous TRIG'
                    : 'Single-shot trigger (capture one frame and hold)'
            }
            onClick={() => getHandlers()?.onToggleSingleMode()}
        >
            Single
        </Button>
    );
}

function RearmButton({ snapshot, getHandlers }: PartProps) {
    if (snapshot.mode !== 'single') {
        return null;
    }
    return (
        <Button
            size="xs"
            className="scope-btn scope-overlay-rearm"
            title="Re-arm single-shot capture"
            aria-label="Re-arm single-shot capture"
            onClick={() => getHandlers()?.onRearmSingle()}
        >
            ↻
        </Button>
    );
}

const TRIGGERED_LABEL: Record<ScopeTriggerRole, string> = {
    follower: 'SYNC',
    self: 'TRIG',
    source: 'SRC',
};

function modeLabel(mode: ScopeActiveMode, role: ScopeTriggerRole): string {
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

function modeVariant(mode: ScopeActiveMode, role: ScopeTriggerRole) {
    if (mode === 'roll' || (mode === 'trig' && role === 'follower')) {
        return 'secondary';
    }
    const waiting = mode === 'arm' || mode === 'wait';
    return waiting || (mode === 'trig' && role === 'source')
        ? 'warning'
        : 'primary-soft';
}

function ModeButton({ snapshot, getHandlers }: PartProps) {
    const { mode, triggerRole } = snapshot;
    return (
        <Button
            size="xs"
            variant={modeVariant(mode, triggerRole)}
            className="scope-btn scope-mode-badge"
            title={
                mode === 'roll'
                    ? 'Rolling mode — click to switch to Triggered (TRIG)'
                    : 'Triggered mode — click to switch to Rolling (ROLL)'
            }
            onClick={() => getHandlers()?.onToggleTriggerMode()}
        >
            <span className="scope-mode-dot" />
            <span className="scope-mode-label">
                {modeLabel(mode, triggerRole)}
            </span>
        </Button>
    );
}

/** A pane's right gutter: its mode, `readout`, and its own scale controls
 *  unless a group bar holds them. */
export function ScopePaneControls({
    state,
    getHandlers,
    readout,
    showScale,
}: ControlsProps & {
    /** Element the frame loop writes the live readouts into. */
    readout: HTMLElement;
    showScale: boolean;
}) {
    const part = { getHandlers, snapshot: useSnapshot(state) };
    return (
        <>
            <div className="scope-header-row">
                <ModeButton {...part} />
                {showScale && (
                    <div className="scope-header-actions">
                        <RearmButton {...part} />
                        <SingleButton {...part} />
                    </div>
                )}
            </div>
            <div
                className="scope-readout-slot"
                ref={(slot) => slot?.replaceChildren(readout)}
            />
            {showScale && (
                <div className="scope-scale-grid">
                    <TimebaseSelect {...part} />
                    <RangeControls {...part} />
                </div>
            )}
        </>
    );
}

function BarGroup({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="scope-group-bar-group">
            <span className="scope-group-bar-label">{label}</span>
            {children}
        </div>
    );
}

/** The controls every pane of a split scope shares. */
export function ScopeGroupBarControls({
    state,
    getHandlers,
    triggerOptions,
}: ControlsProps & { triggerOptions: readonly ScopeTriggerOption[] }) {
    const snapshot = useSnapshot(state);
    const part = { getHandlers, snapshot };
    const { chordName, triggerSource } = snapshot;
    return (
        <>
            {chordName && (
                <span
                    className="scope-group-bar-chord"
                    title={`Detected chord across lanes: ${chordName}`}
                >
                    {chordName}
                </span>
            )}
            <BarGroup label="Timebase">
                <TimebaseSelect {...part} />
            </BarGroup>
            <BarGroup label="Range">
                <RangeControls {...part} />
            </BarGroup>
            {triggerOptions.length > 0 && (
                <>
                    <span className="scope-group-bar-sep" />
                    <BarGroup label="Trigger">
                        <Select
                            compact
                            className={`scope-select scope-overlay-trigger${triggerSource ? ' scope-select--source' : ''}`}
                            title="Align all panes to one trigger source, or trigger each lane independently"
                            value={triggerSource ?? ''}
                            options={[
                                { label: 'Per lane', value: '' },
                                ...triggerOptions.map(({ label, laneKey }) => ({
                                    label,
                                    value: laneKey,
                                })),
                            ]}
                            onChange={(laneKey) => {
                                const picked = triggerOptions.find(
                                    (option) => option.laneKey === laneKey,
                                );
                                getHandlers()?.onSelectTriggerSource(
                                    picked?.laneKey ?? null,
                                    picked?.spec ?? null,
                                );
                            }}
                        />
                        <SingleButton {...part} />
                        <RearmButton {...part} />
                    </BarGroup>
                </>
            )}
        </>
    );
}
