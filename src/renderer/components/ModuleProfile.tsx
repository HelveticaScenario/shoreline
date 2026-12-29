import { useEffect, useState } from 'react';
import type { OnChangeFn, SortingState } from '@tanstack/react-table';
import electronAPI from '../electronAPI';
import { useAudioState, useModuleTimings } from '../queries/engine';
import { Dialog, SegmentedControl, Select } from './ui';
import { ModuleProfileTable } from './moduleProfile/ModuleProfileTable';
import {
    profileColumns,
    toDisplayRows,
    type Unit,
} from './moduleProfile/columns';
import './ModuleProfile.css';

interface ModuleProfileProps {
    isOpen: boolean;
    onClose: () => void;
}

const SAMPLE_RATE_OPTIONS = [
    { label: 'Every callback', value: '1' },
    { label: '1 in 4', value: '4' },
    { label: '1 in 16', value: '16' },
    { label: '1 in 64', value: '64' },
];

/** Has the engine time its modules while mounted, which is while the dialog is
 *  open. */
function ModuleTimings({
    sampleRateHz,
    unit,
    sorting,
    onSortingChange,
}: {
    sampleRateHz: number;
    unit: Unit;
    sorting: SortingState;
    onSortingChange: OnChangeFn<SortingState>;
}) {
    const [profiling, setProfiling] = useState(false);
    const { data: rows } = useModuleTimings(profiling);

    // The engine counts enables, so each needs exactly one disable, sent by
    // the cleanup even when the enable has yet to settle.
    useEffect(() => {
        let mounted = true;
        electronAPI.synthesizer
            .setModuleProfilingEnabled(true)
            .then(() => {
                if (mounted) setProfiling(true);
            })
            .catch(console.error);
        return () => {
            mounted = false;
            electronAPI.synthesizer
                .setModuleProfilingEnabled(false)
                .catch(console.error);
        };
    }, []);

    if (!rows) {
        return <div className="module-profile-loading">Loading…</div>;
    }
    const data = toDisplayRows(rows);
    if (data.length === 0) {
        return (
            <div className="module-profile-loading">
                No module activity yet.
            </div>
        );
    }
    return (
        <ModuleProfileTable
            data={data}
            columns={profileColumns(data, unit, sampleRateHz)}
            sorting={sorting}
            onSortingChange={onSortingChange}
        />
    );
}

export function ModuleProfile({ isOpen, onClose }: ModuleProfileProps) {
    const [sorting, setSorting] = useState<SortingState>([
        { id: 'self', desc: true },
    ]);
    const [sampleRate, setSampleRate] = useState(16);
    const [unit, setUnit] = useState<Unit>('ns');
    const { data: audioState } = useAudioState(isOpen);
    const sampleRateHz = audioState?.sampleRate ?? 48000;
    const bufferSize = audioState?.bufferSize || 256;

    // The dropdown sets how many audio callbacks the engine times (1 in
    // `sampleRate`). That setting is separate from the enable refcount and
    // the polling loop, so a change never toggles profiling off and on
    // (which would blip the global and flash "Loading…").
    useEffect(() => {
        if (!isOpen) return;
        electronAPI.synthesizer
            .setModuleProfilingSampleRate(sampleRate)
            .catch(console.error);
    }, [isOpen, sampleRate]);

    const unitOptions = [
        { label: 'ns', value: 'ns' as const },
        {
            label: '%',
            title: `% of audio callback budget — ${bufferSize} frames at ${sampleRateHz} Hz = ${((bufferSize * 1e6) / sampleRateHz).toFixed(2)} ms per callback`,
            value: 'pct' as const,
        },
    ];

    return (
        <Dialog
            open={isOpen}
            onClose={onClose}
            title="Module Profile"
            size="lg"
            headerActions={
                <div className="module-profile-controls">
                    <SegmentedControl
                        options={unitOptions}
                        value={unit}
                        onChange={setUnit}
                        size="sm"
                        ariaLabel="Display unit"
                    />
                    <label className="module-profile-rate-label">
                        Sample
                        <Select
                            size="sm"
                            aria-label="Sample rate"
                            value={String(sampleRate)}
                            options={SAMPLE_RATE_OPTIONS}
                            onChange={(v) => setSampleRate(Number(v))}
                        />
                    </label>
                </div>
            }
        >
            <p className="module-profile-legend">
                Per-sample averages. <strong>Self</strong>: time in this
                module's own DSP. <strong>Params</strong>: time fetching cable
                inputs from upstream (their cost shows in their own Self).{' '}
                <strong>Total</strong>: Self + Params. <strong>Mode</strong>:{' '}
                <em>sample</em> = in a feedback cycle (per-sample wrapper);{' '}
                <em>block</em> = acyclic (per-block wrapper).
            </p>
            <ModuleTimings
                sampleRateHz={sampleRateHz}
                unit={unit}
                sorting={sorting}
                onSortingChange={setSorting}
            />
        </Dialog>
    );
}
