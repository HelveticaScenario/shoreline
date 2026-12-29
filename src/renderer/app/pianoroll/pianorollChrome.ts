import './pianoroll.css';
import { isBlackKey, mod, pitchClass } from '../../../shared/dsl/sliderUnits';
import { noteName, type RollFrame } from './pianorollFrame';

/** A roll zone's height in CSS px. */
export const PIANOROLL_HEIGHT = 200;

export const RULER_HEIGHT = 18;
export const CHORD_STRIP_HEIGHT = 22;
/** The zone's top and bottom border. */
const BORDERS = 2;

/** Room each bar number needs on the ruler, in CSS px. */
const BAR_LABEL_WIDTH = 28;

/** Room the ruler keeps clear for `now` at its right end, in CSS px. */
const NOW_LABEL_WIDTH = 36;

/** A key name's height, in CSS px. */
const KEY_LABEL_HEIGHT = 13;

/** A strip cell's left padding, in CSS px. */
export const CELL_PADDING = 4;

/** A label's padding and border inside its cell, in CSS px. */
export const LABEL_INSET = CELL_PADDING + 1;

function div(className: string, parent: HTMLElement): HTMLDivElement {
    const el = document.createElement('div');
    el.className = className;
    parent.appendChild(el);
    return el;
}

/** Give `el` `text`, touching the DOM only when it changes. */
function setText(el: HTMLElement, text: string): void {
    if (el.textContent !== text) {
        el.textContent = text;
    }
}

/** Grow or shrink `pool` to `count` children of `parent`, made by `make`. */
function sizePool<T extends HTMLElement>(
    pool: T[],
    count: number,
    parent: HTMLElement,
    make: () => T,
): void {
    while (pool.length < count) {
        const el = make();
        parent.appendChild(el);
        pool.push(el);
    }
    while (pool.length > count) {
        pool.pop()!.remove();
    }
}

/** A strip cell holding a label that can slide along it. */
function labelCell(className: string): HTMLDivElement {
    const el = document.createElement('div');
    el.className = className;
    const label = document.createElement('span');
    label.className = 'pianoroll-label';
    el.appendChild(label);
    return el;
}

/** A cell laid this frame, its label still to slide. */
interface LaidCell {
    cell: HTMLDivElement;
    left: number;
    width: number;
    /** Hide a label longer than the whole cell, cell edge and all. */
    hideCut: boolean;
}

/**
 * Lay `cell` from `left` to `left + width` px in its strip and give it
 * `text`. `look` names what sets the label's width, so the label is measured
 * again only when that changes.
 */
function layCell(
    cell: HTMLDivElement,
    left: number,
    width: number,
    text: string,
    look: string,
): void {
    const label = cell.firstElementChild as HTMLSpanElement;
    cell.style.left = `${left}px`;
    cell.style.width = `${width}px`;
    if (label.dataset.look !== look) {
        label.textContent = text;
        label.dataset.look = look;
        delete label.dataset.width;
    }
}

/**
 * Slide each laid cell's label: it rides the strip's left edge until the
 * cell's end pushes it off. Labels measured afresh are read together, after
 * every write, so a frame lays out once.
 */
function slideLabels(laid: LaidCell[]): void {
    const labels = laid.map(
        ({ cell }) => cell.firstElementChild as HTMLElement,
    );
    for (const label of labels) {
        if (label.dataset.width === undefined && label.scrollWidth > 0) {
            label.dataset.width = String(label.scrollWidth);
        }
    }
    laid.forEach(({ cell, left, width, hideCut }, i) => {
        const label = labels[i];
        const labelWidth = Number(label.dataset.width ?? 0);
        cell.toggleAttribute(
            'data-cut',
            hideCut && labelWidth > width - LABEL_INSET,
        );
        const slide = labelSlide(left, width, labelWidth);
        label.style.transform = slide > 0 ? `translateX(${slide}px)` : '';
    });
}

/**
 * Clock bar indices to number on a ruler starting at `from` bars up to `right`
 * px, thinned so consecutive labels sit at least `BAR_LABEL_WIDTH` px apart
 * while staying aligned to repeat starts when `barPeriod` is set.
 */
export function rulerBars(
    from: number,
    right: number,
    barPeriod: number | null,
    barWidth: number,
): number[] {
    if (
        !(barWidth > 0) ||
        !Number.isFinite(barWidth) ||
        !(right > 0) ||
        !Number.isFinite(from)
    ) {
        return [];
    }
    const every = Math.max(1, Math.ceil(BAR_LABEL_WIDTH / barWidth));
    const period =
        barPeriod !== null && Number.isInteger(barPeriod) && barPeriod > 0
            ? barPeriod
            : null;
    const step =
        period !== null && every >= period
            ? Math.ceil(every / period) * period
            : every;
    const uniform = period === null || every >= period;
    const clampedFrom = Math.max(0, from);
    let first: number;
    if (uniform) {
        first = Math.floor(clampedFrom / step) * step;
    } else {
        const pStart = Math.floor(clampedFrom / period) * period;
        const lastInPeriod = Math.floor((period - every) / every) * every;
        const offset = Math.min(
            Math.floor((Math.floor(clampedFrom) - pStart) / every) * every,
            lastInPeriod,
        );
        first = pStart + Math.max(0, offset);
    }
    const bars: number[] = [];
    for (let bar = first; (bar - from) * barWidth < right;) {
        bars.push(bar);
        let nextBar: number;
        if (uniform) {
            nextBar = bar + step;
        } else {
            const inPeriod = mod(bar, period);
            const nextInPeriod = inPeriod + every;
            nextBar =
                nextInPeriod + every <= period
                    ? bar + every
                    : bar + (period - inPeriod);
        }
        if (nextBar <= bar) {
            break;
        }
        bar = nextBar;
    }
    return bars;
}

/** The ruler's numbered bars at `barWidth` px a bar, each reaching to the next,
 *  short of the label `now` when the roll shows it. */
export function rulerCells(
    frame: RollFrame,
    barWidth: number,
): { label: string; left: number; width: number }[] {
    const right =
        frame.length * barWidth -
        (frame.playhead === null ? NOW_LABEL_WIDTH : 0);
    const bars = rulerBars(frame.from, right, frame.barPeriod, barWidth);
    return bars.map((bar, i) => {
        const left = (bar - frame.from) * barWidth;
        const width =
            i + 1 < bars.length
                ? Math.min((bars[i + 1] - bar) * barWidth, right - left)
                : right - left;
        return { label: frame.barLabel(bar), left, width };
    });
}

/** How far a label `labelWidth` wide slides along a cell from `left` to
 *  `left + width`: it rides the strip's left edge until the cell's end. */
export function labelSlide(
    left: number,
    width: number,
    labelWidth: number,
): number {
    return Math.max(
        0,
        Math.min(Math.max(0, -left), width - LABEL_INSET - labelWidth),
    );
}

/** The voices, keys and bars a roll of `lanes` voices shows. */
export function rollFacts(frame: RollFrame, lanes: number): string[] {
    const length = Number(frame.length.toFixed(3));
    const bars = `${length} ${length === 1 ? 'bar' : 'bars'}`;
    return [
        `${lanes} ${lanes === 1 ? 'voice' : 'voices'}`,
        `${noteName(frame.low)}–${noteName(frame.high)}`,
        frame.playhead === null ? `${bars} back` : bars,
    ];
}

/**
 * The names of the Cs beside a grid `gridHeight` tall. Each sits on top of
 * its line, centred on its row when the row is tall enough to hold it, and
 * only every few octaves when octaves are too short to hold one each.
 */
export function keyLabels(
    low: number,
    high: number,
    gridHeight: number,
): { name: string; top: number; height: number }[] {
    const rowHeight = gridHeight / (high - low + 1);
    const octaves = Math.ceil(KEY_LABEL_HEIGHT / (rowHeight * 12));
    const height = Math.max(rowHeight, KEY_LABEL_HEIGHT);
    const labels: ReturnType<typeof keyLabels> = [];
    for (let c = Math.ceil(low / 12) * 12; c <= high; c += 12) {
        const top = gridHeight - (c - low) * rowHeight - height;
        if (mod(c / 12, octaves) === 0 && top >= 0) {
            labels.push({ height, name: noteName(c), top });
        }
    }
    return labels;
}

/**
 * The HTML around a roll's canvas: the keys on the left, the bar ruler and
 * chord names along the top, and what sounds now on the right. Each frame
 * moves or relabels the elements it already has.
 */
export class PianorollChrome {
    readonly root: HTMLDivElement;
    readonly canvas: HTMLCanvasElement;
    /** The canvas's height in CSS px. */
    readonly gridHeight: number;
    private readonly lanes: number;
    private readonly keys: HTMLDivElement;
    private readonly ruler: HTMLDivElement;
    private readonly now: HTMLDivElement;
    private readonly chordStrip: HTMLDivElement;
    private readonly empty: HTMLDivElement;
    private readonly current: HTMLDivElement;
    private readonly currentNotes: HTMLDivElement;
    private readonly facts: HTMLDivElement;
    private readonly barPool: HTMLDivElement[] = [];
    private readonly chordPool: HTMLDivElement[] = [];
    private readonly resizeObserver: ResizeObserver;
    private keyRange = '';
    /** The note grid's width in CSS px, 0 while the zone is not laid out. */
    private gridWidth = 0;
    /** Called when the note grid changes width. */
    onResize: (() => void) | null = null;

    constructor(lanes: number) {
        this.lanes = lanes;
        this.gridHeight =
            PIANOROLL_HEIGHT - BORDERS - RULER_HEIGHT - CHORD_STRIP_HEIGHT;

        this.root = document.createElement('div');
        this.root.className = 'pianoroll-zone';
        const roll = div('pianoroll', this.root);
        roll.style.setProperty('--pianoroll-ruler', `${RULER_HEIGHT}px`);
        roll.style.setProperty('--pianoroll-chords', `${CHORD_STRIP_HEIGHT}px`);
        roll.style.setProperty('--pianoroll-cell-padding', `${CELL_PADDING}px`);
        roll.style.setProperty('--pianoroll-now-width', `${NOW_LABEL_WIDTH}px`);
        div('pianoroll-corner', roll);
        this.ruler = div('pianoroll-ruler', roll);
        this.now = div('pianoroll-now', this.ruler);
        this.chordStrip = div('pianoroll-chords', roll);
        this.keys = div('pianoroll-keys', roll);
        const grid = div('pianoroll-grid', roll);
        this.canvas = document.createElement('canvas');
        this.canvas.style.height = `${this.gridHeight}px`;
        grid.appendChild(this.canvas);
        this.empty = div('pianoroll-empty', grid);
        this.empty.textContent = '~';
        const stats = div('pianoroll-stats', roll);
        this.current = div('pianoroll-current', stats);
        this.currentNotes = div('pianoroll-current-notes', stats);
        this.facts = div('pianoroll-facts', stats);
        this.resizeObserver = new ResizeObserver(([entry]) => {
            if (entry.contentRect.width !== this.gridWidth) {
                this.gridWidth = entry.contentRect.width;
                this.onResize?.();
            }
        });
        this.resizeObserver.observe(grid);
    }

    dispose(): void {
        this.resizeObserver.disconnect();
        this.onResize = null;
    }

    update(frame: RollFrame): void {
        if (this.gridWidth === 0) {
            return;
        }
        this.updateKeys(frame.low, frame.high);
        const barWidth = this.gridWidth / frame.length;
        slideLabels([
            ...this.layRuler(frame, barWidth),
            ...this.layChords(frame, barWidth),
        ]);
        const empty = frame.notes.length === 0;
        if (this.empty.hidden === empty) {
            this.empty.hidden = !empty;
        }
        setText(this.current, frame.current?.name ?? '');
        setText(
            this.currentNotes,
            frame.current && frame.current.notes.length > 1
                ? frame.current.notes.join(' ')
                : '',
        );
        setText(this.facts, rollFacts(frame, this.lanes).join('\n'));
    }

    private updateKeys(low: number, high: number): void {
        const range = `${low}:${high}`;
        if (range === this.keyRange) {
            return;
        }
        this.keyRange = range;
        this.keys.replaceChildren();
        for (let semitone = high; semitone >= low; semitone--) {
            const key = div('pianoroll-key', this.keys);
            if (isBlackKey(semitone)) {
                key.dataset.black = '';
            }
            if (pitchClass(semitone) === 0) {
                key.dataset.c = '';
            }
        }
        for (const { height, name, top } of keyLabels(
            low,
            high,
            this.gridHeight,
        )) {
            const label = div('pianoroll-key-label', this.keys);
            label.textContent = name;
            label.style.top = `${top}px`;
            label.style.height = `${height}px`;
        }
    }

    private layRuler(frame: RollFrame, barWidth: number): LaidCell[] {
        const cells = rulerCells(frame, barWidth);
        sizePool(this.barPool, cells.length, this.ruler, () =>
            labelCell('pianoroll-bar'),
        );
        setText(this.now, frame.playhead === null ? 'now' : '');
        return cells.map(({ label, left, width }, i) => {
            const cell = this.barPool[i];
            layCell(cell, left, width, label, label);
            return { cell, hideCut: false, left, width };
        });
    }

    private layChords(frame: RollFrame, barWidth: number): LaidCell[] {
        const visible = frame.chords.filter(
            (chord) => (chord.end - chord.start) * barWidth > LABEL_INSET,
        );
        sizePool(this.chordPool, visible.length, this.chordStrip, () =>
            labelCell('pianoroll-chord'),
        );
        return visible.map((chord, i) => {
            const cell = this.chordPool[i];
            if (cell.dataset.time !== chord.time) {
                cell.dataset.time = chord.time;
            }
            if (cell.title !== chord.name) {
                cell.title = chord.name;
            }
            // A chord keeps its whole extent, past the strip's edges if it
            // runs past them, so its name can slide along it. Its weight
            // follows its time, so that changes the name's width too. A name
            // cut short reads as noise, so one that cannot fit is hidden.
            const left = chord.start * barWidth;
            const width = (chord.end - chord.start) * barWidth;
            layCell(
                cell,
                left,
                width,
                chord.name,
                `${chord.time}:${chord.name}`,
            );
            return { cell, hideCut: true, left, width };
        });
    }
}

const chromes = new WeakMap<HTMLCanvasElement, PianorollChrome>();

/** Build a roll's chrome, its canvas registered so the draw loop finds it. */
export function createPianorollChrome(lanes: number): PianorollChrome {
    const chrome = new PianorollChrome(lanes);
    chromes.set(chrome.canvas, chrome);
    return chrome;
}

/** The chrome around a roll canvas, if it is one. */
export function chromeOf(
    canvas: HTMLCanvasElement,
): PianorollChrome | undefined {
    return chromes.get(canvas);
}
