import { SCOPE_PLOT_PAD_Y_CSS, voltageToPlotY } from './oscilloscope';
import {
    attachWindowDrag,
    setData,
    setText,
    setVisible,
} from './scopeChromeDom';

interface ScopeTriggerHandleHost {
    readonly plotArea: HTMLDivElement;
    heightPx(): number;
    range(): [number, number];
    onDrag(volts: number): void;
    onCommit(volts: number): void;
    onCancel(): void;
}

/** Draggable trigger threshold overlay on a scope's plot area. */
export class ScopeTriggerHandle {
    readonly root: HTMLDivElement;
    private readonly tag: HTMLSpanElement;
    private readonly host: ScopeTriggerHandleHost;
    private readonly cancelDrag: () => void;
    /** Threshold the handle shows, in volts. */
    level: number | null = null;
    private visible = false;
    private dragging = false;

    constructor(host: ScopeTriggerHandleHost) {
        this.host = host;

        this.root = document.createElement('div');
        this.root.className = 'scope-trigger-handle';
        this.root.style.display = 'none';
        this.root.title =
            'Drag vertically to adjust trigger threshold (double-click to reset)';
        const triggerArrow = document.createElement('span');
        triggerArrow.className = 'scope-trigger-arrow';
        this.tag = document.createElement('span');
        this.tag.className = 'scope-trigger-tag';
        this.tag.textContent = '0.00v';
        this.root.appendChild(triggerArrow);
        this.root.appendChild(this.tag);

        const voltsFromClientY = (clientY: number): number => {
            const rect = host.plotArea.getBoundingClientRect();
            const relY = clientY - rect.top;
            const [minV, maxV] = host.range();
            const plotH = Math.max(
                1,
                host.heightPx() - 2 * SCOPE_PLOT_PAD_Y_CSS,
            );
            const t = Math.max(
                0,
                Math.min(1, 1 - (relY - SCOPE_PLOT_PAD_Y_CSS) / plotH),
            );
            let volts = minV + t * (maxV - minV);
            if (
                minV < 0 &&
                maxV > 0 &&
                Math.abs(volts) < (maxV - minV) * 0.015
            ) {
                volts = 0;
            }
            return Math.round(volts * 100) / 100;
        };

        let startY = 0;
        let currentVolts = 0;
        let moved = false;

        this.cancelDrag = attachWindowDrag(this.root, {
            onEnd: (committed) => {
                this.dragging = false;
                setData(this.root, 'dragging', 'false');
                if (committed && moved) {
                    host.onCommit(currentVolts);
                } else if (!committed && moved) {
                    host.onCancel();
                }
            },
            onMove: (ev) => {
                if (!moved && Math.abs(ev.clientY - startY) < 2) {
                    return;
                }
                const nextVolts = voltsFromClientY(ev.clientY);
                if (moved && nextVolts === currentVolts) {
                    return;
                }
                moved = true;
                currentVolts = nextVolts;
                this.level = nextVolts;
                this.render(this.visible);
                host.onDrag(nextVolts);
            },
            onStart: (e) => {
                this.dragging = true;
                setData(this.root, 'dragging', 'true');
                startY = e.clientY;
                currentVolts = this.level ?? voltsFromClientY(e.clientY);
                moved = false;
            },
        });

        this.root.addEventListener?.('dblclick', (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            const [minV, maxV] = host.range();
            const resetVolts =
                minV < 0 && maxV > 0
                    ? 0
                    : Math.round((minV + maxV) * 0.5 * 100) / 100;
            this.level = resetVolts;
            this.render(this.visible);
            host.onCommit(resetVolts);
        });
    }

    /** Clean up any active window listeners (e.g. if disposed mid-drag). */
    dispose(): void {
        this.cancelDrag();
    }

    /** True while the user is actively dragging the handle. */
    isDragging(): boolean {
        return this.dragging;
    }

    /** Show the handle at `level` when `visible`, clamped inside the plot's padding. */
    render(visible: boolean): void {
        this.visible = visible;
        const show = this.level !== null && visible;
        setVisible(this.root, show);
        if (!show || this.level === null) {
            return;
        }
        const [minV, maxV] = this.host.range();
        const h = this.host.heightPx();
        const rawY = voltageToPlotY(this.level, minV, maxV, h);
        const minY = SCOPE_PLOT_PAD_Y_CSS;
        const maxY = Math.max(minY, h - SCOPE_PLOT_PAD_Y_CSS);
        const clampedY = Math.max(minY, Math.min(maxY, rawY));
        const topPx = `${clampedY.toFixed(1)}px`;
        if (this.root.style.top !== topPx) {
            this.root.style.top = topPx;
        }
        const level = Math.abs(this.level) < 0.005 ? 0 : this.level;
        const sign = level >= 0.005 ? '+' : '';
        setText(this.tag, `${sign}${level.toFixed(2)}v`);
    }
}
