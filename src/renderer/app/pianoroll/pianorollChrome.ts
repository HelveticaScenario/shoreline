import './pianoroll.css';
import { noteName, type RollFrame } from './pianorollFrame';

/** A roll zone's height in CSS px. */
export const PIANOROLL_HEIGHT = 200;

const RULER_HEIGHT = 16;
const CHORD_STRIP_HEIGHT = 20;
/** The zone's top and bottom border. */
const BORDERS = 2;

/** Room each bar number needs on the ruler, in CSS px. */
const BAR_LABEL_WIDTH = 28;

/** Room the ruler keeps clear for `now` at its right end, in CSS px. */
const NOW_LABEL_WIDTH = 36;

/** A key name's height, in CSS px. */
const KEY_LABEL_HEIGHT = 11;

/** A label's padding and border inside its cell, in CSS px. */
const LABEL_INSET = 5;

/** Black keys by pitch class. */
const BLACK_KEYS = new Set([1, 3, 6, 8, 10]);

function div(className: string, parent: HTMLElement): HTMLDivElement {
    const el = document.createElement('div');
    el.className = className;
    parent.appendChild(el);
    return el;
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

/**
 * Lay `cell` from `left` to `left + width` px in its strip and give it
 * `text`. The label rides the strip's left edge until the cell's end pushes
 * it off; one longer than the whole cell is hidden when `hideCut` is set and
 * otherwise stays put and is cut short. `look` names what sets the label's
 * width, so it is measured again only when that changes.
 */
function placeLabel(
    cell: HTMLDivElement,
    left: number,
    width: number,
    text: string,
    look: string,
    hideCut = false,
): void {
    const label = cell.firstElementChild as HTMLSpanElement;
    cell.style.left = `${left}px`;
    cell.style.width = `${width}px`;
    if (label.dataset.look !== look) {
        label.textContent = text;
        label.dataset.look = look;
        label.dataset.width = String(label.scrollWidth);
    }
    const slide = width - LABEL_INSET - Number(label.dataset.width);
    label.style.visibility = hideCut && slide < 0 ? 'hidden' : '';
    label.style.transform =
        slide > 0 ? `translateX(${Math.min(Math.max(0, -left), slide)}px)` : '';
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
    private readonly chordStrip: HTMLDivElement | null;
    private readonly grid: HTMLDivElement;
    private readonly empty: HTMLDivElement;
    private readonly current: HTMLDivElement;
    private readonly currentNotes: HTMLDivElement;
    private readonly facts: HTMLDivElement;
    private readonly barPool: HTMLDivElement[] = [];
    private readonly chordPool: HTMLDivElement[] = [];
    private keyRange = '';

    constructor(lanes: number) {
        this.lanes = lanes;
        const showChords = lanes > 1;
        this.gridHeight =
            PIANOROLL_HEIGHT -
            BORDERS -
            RULER_HEIGHT -
            (showChords ? CHORD_STRIP_HEIGHT : 0);

        this.root = document.createElement('div');
        this.root.className = 'pianoroll-zone';
        const roll = div('pianoroll', this.root);
        div('pianoroll-corner', roll);
        this.ruler = div('pianoroll-ruler', roll);
        this.now = div('pianoroll-now', this.ruler);
        this.chordStrip = showChords ? div('pianoroll-chords', roll) : null;
        this.keys = div('pianoroll-keys', roll);
        this.grid = div('pianoroll-grid', roll);
        this.canvas = document.createElement('canvas');
        this.canvas.style.height = `${this.gridHeight}px`;
        this.grid.appendChild(this.canvas);
        this.empty = div('pianoroll-empty', this.grid);
        this.empty.textContent = '~';
        const stats = div('pianoroll-stats', roll);
        this.current = div('pianoroll-current', stats);
        this.currentNotes = div('pianoroll-current-notes', stats);
        this.facts = div('pianoroll-facts', stats);
    }

    update(frame: RollFrame): void {
        this.updateKeys(frame.low, frame.high);
        this.updateRuler(frame);
        this.updateChords(frame);
        this.empty.hidden = frame.notes.length > 0;
        this.current.textContent = frame.current?.name ?? '';
        this.currentNotes.textContent =
            frame.current && frame.current.notes.length > 1
                ? frame.current.notes.join(' ')
                : '';
        const { length } = frame;
        this.facts.innerText = [
            `${this.lanes} ${this.lanes === 1 ? 'voice' : 'voices'}`,
            `${noteName(frame.low)}–${noteName(frame.high)}`,
            frame.playhead === null
                ? `${length} bars back`
                : `${length} ${length === 1 ? 'bar' : 'bars'}`,
        ].join('\n');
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
            const pitchClass = ((semitone % 12) + 12) % 12;
            if (BLACK_KEYS.has(pitchClass)) {
                key.dataset.black = '';
            }
            if (pitchClass === 0) {
                key.dataset.c = '';
            }
        }
        // Each C's name sits on top of its line, centred on its row when the
        // row is tall enough to hold it, and only every few octaves when
        // octaves are too short to hold one each.
        const rowHeight = this.gridHeight / (high - low + 1);
        const octaves = Math.ceil(KEY_LABEL_HEIGHT / (rowHeight * 12));
        const height = Math.max(rowHeight, KEY_LABEL_HEIGHT);
        for (let c = Math.ceil(low / 12) * 12; c <= high; c += 12) {
            const bottom = this.gridHeight - (c - low) * rowHeight;
            if (
                (((c / 12) % octaves) + octaves) % octaves !== 0 ||
                bottom - height < 0
            ) {
                continue;
            }
            const label = div('pianoroll-key-label', this.keys);
            label.textContent = noteName(c);
            label.style.top = `${bottom - height}px`;
            label.style.height = `${height}px`;
        }
    }

    private updateRuler(frame: RollFrame): void {
        const barWidth = this.grid.clientWidth / frame.length;
        // Thinned so each number has room; a number spans the bars up to the
        // next one.
        const every = Math.max(1, Math.ceil(BAR_LABEL_WIDTH / (barWidth || 1)));
        const right =
            frame.length * barWidth -
            (frame.playhead === null ? NOW_LABEL_WIDTH : 0);
        const bars = frame.bars.filter(
            (bar) => bar.bar % every === 0 && bar.at * barWidth < right,
        );
        sizePool(this.barPool, bars.length, this.ruler, () =>
            labelCell('pianoroll-bar'),
        );
        bars.forEach((bar, i) => {
            const left = bar.at * barWidth;
            const width = Math.min(every * barWidth, right - left);
            placeLabel(this.barPool[i], left, width, bar.label, bar.label);
        });
        this.now.textContent = frame.playhead === null ? 'now' : '';
    }

    private updateChords(frame: RollFrame): void {
        if (!this.chordStrip) {
            return;
        }
        const chords = frame.chords.filter(
            (c) => c.end > 0 && c.start < frame.length,
        );
        sizePool(this.chordPool, chords.length, this.chordStrip, () =>
            labelCell('pianoroll-chord'),
        );
        const barWidth = this.chordStrip.clientWidth / frame.length;
        chords.forEach((chord, i) => {
            const cell = this.chordPool[i];
            cell.dataset.time = chord.time;
            cell.title = chord.name;
            // A chord keeps its whole extent, past the strip's edges if it
            // runs past them, so its name can slide along it. Its weight
            // follows its time, so that changes the name's width too. A name
            // cut short reads as noise, so one that cannot fit is hidden.
            placeLabel(
                cell,
                chord.start * barWidth,
                (chord.end - chord.start) * barWidth,
                chord.name,
                `${chord.time}:${chord.name}`,
                true,
            );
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
