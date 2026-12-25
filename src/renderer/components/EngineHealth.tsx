import { useEffect, useState } from 'react';
import type { AudioBudgetSnapshot } from '@modular/core';
import electronAPI from '../electronAPI';
import { Dialog } from './ui';
import './EngineHealth.css';

interface EngineHealthProps {
    isOpen: boolean;
    onClose: () => void;
}

function usageClass(usage: number): string {
    if (usage >= 0.8) return 'danger';
    if (usage >= 0.5) return 'warning';
    return '';
}

function formatUsage(usage: number): string {
    return `${(usage * 100).toFixed(1)}%`;
}

function formatNs(ns: number): string {
    return `${ns.toFixed(0)} ns/sample`;
}

export function EngineHealth({ isOpen, onClose }: EngineHealthProps) {
    const [snapshot, setSnapshot] = useState<AudioBudgetSnapshot | null>(null);

    useEffect(() => {
        if (!isOpen) return;

        let cancelled = false;

        const poll = () => {
            electronAPI.synthesizer
                .getHealth()
                .then((data) => {
                    if (!cancelled) setSnapshot(data);
                })
                .catch(console.error);
        };

        poll();
        const intervalId = setInterval(poll, 1000);

        return () => {
            cancelled = true;
            clearInterval(intervalId);
            // Reset snapshot so next open shows "Loading…" instead of stale data.
            setSnapshot(null);
        };
    }, [isOpen]);

    return (
        <Dialog
            open={isOpen}
            onClose={onClose}
            title="Engine Health"
            size="sm"
            panelClassName="engine-health-panel"
        >
            {snapshot === null ? (
                <div className="engine-health-loading">Loading…</div>
            ) : (
                <div className="engine-health-section">
                    <p className="engine-health-section-title">Audio CPU</p>
                    <div className="engine-health-row">
                        <span className="engine-health-label">Average</span>
                        <div className="engine-health-values">
                            <span
                                className={`engine-health-usage ${usageClass(snapshot.avgUsage)}`}
                            >
                                {formatUsage(snapshot.avgUsage)}
                            </span>
                            <span className="engine-health-ns">
                                {formatNs(snapshot.avgNsPerSample)}
                            </span>
                        </div>
                    </div>
                    <div className="engine-health-row">
                        <span className="engine-health-label">Peak</span>
                        <div className="engine-health-values">
                            <span
                                className={`engine-health-usage ${usageClass(snapshot.peakUsage)}`}
                            >
                                {formatUsage(snapshot.peakUsage)}
                            </span>
                            <span className="engine-health-ns">
                                {formatNs(snapshot.peakNsPerSample)}
                            </span>
                        </div>
                    </div>
                </div>
            )}
        </Dialog>
    );
}
