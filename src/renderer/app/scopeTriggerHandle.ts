import { SCOPE_PLOT_PAD_Y_CSS } from './oscilloscope';
import { setData, setText } from './scopeChromeDom';

interface ScopeTriggerHandleHost {
    readonly plotArea: HTMLDivElement;
    heightPx(): number;
    range(): [number, number];
    /** Re-render the handle after a drag or reset moves its level. */
    refresh(): void;
    onDrag(volts: number): void;
    onCommit(volts: number): void;
    onCancel(): void;
}

/** Draggable trigger threshold overlay on a scope's plot area. */
export class ScopeTriggerHandle {
    readonly root: HTMLDivElement;
    private readonly tag: HTMLSpanElement;
    private readonly host: ScopeTriggerHandleHost;
    /** Threshold the handle shows, in volts. */
    level: number | null = null;
    private dragging = false;
    private activeDragCleanup: (() => void) | null = null;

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

        this.root.addEventListener?.('mousedown', (e: MouseEvent) => {
            if (e.button !== 0) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            this.activeDragCleanup?.();

            this.dragging = true;
            setData(this.root, 'dragging', 'true');
            const startY = e.clientY;
            let currentVolts = this.level ?? voltsFromClientY(e.clientY);
            let moved = false;

            const finish = (commit: boolean) => {
                if (typeof window !== 'undefined') {
                    window.removeEventListener('mousemove', onMove);
                    window.removeEventListener('mouseup', onUp);
                    window.removeEventListener('blur', onBlur);
                }
                this.activeDragCleanup = null;
                this.dragging = false;
                setData(this.root, 'dragging', 'false');
                if (commit && moved) {
                    host.onCommit(currentVolts);
                } else if (!commit && moved) {
                    host.onCancel();
                }
            };
            const onMove = (ev: MouseEvent) => {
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
                host.refresh();
                host.onDrag(nextVolts);
            };
            const onUp = () => finish(true);
            const onBlur = () => finish(false);

            this.activeDragCleanup = () => finish(false);
            if (typeof window !== 'undefined') {
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
                window.addEventListener('blur', onBlur);
            }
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
            host.refresh();
            host.onCommit(resetVolts);
        });
    }

    /** Clean up any active window listeners (e.g. if disposed mid-drag). */
    dispose(): void {
        this.activeDragCleanup?.();
    }

    /** True while the user is actively dragging the handle. */
    isDragging(): boolean {
        return this.dragging;
    }

    /** Show the handle at `level` when `visible`, clamped inside the plot's padding. */
    render(visible: boolean): void {
        const show = this.level !== null && visible;
        const display = show ? '' : 'none';
        if (this.root.style.display !== display) {
            this.root.style.display = display;
        }
        if (!show || this.level === null) {
            return;
        }
        const [minV, maxV] = this.host.range();
        const h = this.host.heightPx();
        const plotH = Math.max(1, h - 2 * SCOPE_PLOT_PAD_Y_CSS);
        const span = Math.max(1e-6, maxV - minV);
        const rawY =
            SCOPE_PLOT_PAD_Y_CSS + plotH * (1 - (this.level - minV) / span);
        const minY = SCOPE_PLOT_PAD_Y_CSS;
        const maxY = Math.max(minY, h - SCOPE_PLOT_PAD_Y_CSS);
        const clampedY = Math.max(minY, Math.min(maxY, rawY));
        const topPx = `${clampedY.toFixed(1)}px`;
        if (this.root.style.top !== topPx) {
            this.root.style.top = topPx;
        }
        const level = Math.abs(this.level) < 0.005 ? 0 : this.level;
        const sign = level >= 0.005 ? '+' : '';
        const text = `${sign}${level.toFixed(2)}v`;
        setText(this.tag, text);
    }
}
