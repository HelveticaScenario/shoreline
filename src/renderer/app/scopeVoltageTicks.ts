import { voltageToPlotY } from './oscilloscope';
import { setText, setVisible } from './scopeChromeDom';
import { formatVoltageTick } from './scopeFormat';

/** Left HTML voltage gutter: crisp `5.0v / 0v / -5.0v` ticks beside a scope canvas. */
export class ScopeVoltageTicks {
    readonly root: HTMLDivElement;
    private readonly tickTop: HTMLSpanElement;
    private readonly tickZero: HTMLSpanElement;
    private readonly tickBottom: HTMLSpanElement;

    constructor(initialRange: [number, number], heightPx: number) {
        this.root = document.createElement('div');
        this.root.className = 'scope-gutter-left';
        this.tickTop = document.createElement('span');
        this.tickTop.className = 'scope-tick scope-tick-top';
        this.tickTop.textContent = formatVoltageTick(initialRange[1]);
        this.tickZero = document.createElement('span');
        this.tickZero.className = 'scope-tick scope-tick-zero';
        this.tickZero.textContent = '0v';
        this.tickZero.style.top = '50%';
        this.tickBottom = document.createElement('span');
        this.tickBottom.className = 'scope-tick scope-tick-bottom';
        this.tickBottom.textContent = formatVoltageTick(initialRange[0]);
        this.root.appendChild(this.tickTop);
        this.root.appendChild(this.tickZero);
        this.root.appendChild(this.tickBottom);
        this.updateZeroTick(initialRange[0], initialRange[1], heightPx);
    }

    setRange(range: [number, number], heightPx: number): void {
        setText(this.tickTop, formatVoltageTick(range[1]));
        setText(this.tickBottom, formatVoltageTick(range[0]));
        this.updateZeroTick(range[0], range[1], heightPx);
    }

    updateZeroTick(minV: number, maxV: number, h: number): void {
        const zeroY = voltageToPlotY(0, minV, maxV, h);
        const showZero = minV < 0 && maxV > 0 && zeroY >= 14 && h - zeroY >= 14;
        setVisible(this.tickZero, showZero);
        if (showZero) {
            const topPx = `${Math.round(zeroY)}px`;
            if (this.tickZero.style.top !== topPx) {
                this.tickZero.style.top = topPx;
            }
        }
    }
}
