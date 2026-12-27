import { useEngineHealth } from '../queries/engine';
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

/** Reads the engine while mounted, which is while the dialog is open. */
function AudioLoad() {
    const { data: snapshot } = useEngineHealth();
    if (!snapshot) {
        return <div className="engine-health-loading">Loading…</div>;
    }
    return (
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
    );
}

export function EngineHealth({ isOpen, onClose }: EngineHealthProps) {
    return (
        <Dialog
            open={isOpen}
            onClose={onClose}
            title="Engine Health"
            size="sm"
            panelClassName="engine-health-panel"
        >
            <AudioLoad />
        </Dialog>
    );
}
