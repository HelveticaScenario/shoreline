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

/** A chord name's padding and border inside its chord, in CSS px. */
const CHORD_NAME_INSET = 5;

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

function percent(at: number, length: number): string {
    return `${(at / length) * 100}%`;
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
                div('pianoroll-key-label', key).textContent =
                    noteName(semitone);
            }
        }
    }

    private updateRuler(frame: RollFrame): void {
        const width = this.grid.clientWidth;
        const every = Math.max(
            1,
            Math.ceil(BAR_LABEL_WIDTH / (width / frame.length || 1)),
        );
        const barWidth = width / frame.length;
        const bars = frame.bars.filter(
            (bar, i) =>
                i % every === 0 &&
                (frame.playhead !== null ||
                    (frame.length - bar.at) * barWidth >= NOW_LABEL_WIDTH),
        );
        sizePool(this.barPool, bars.length, this.ruler, () => {
            const el = document.createElement('div');
            el.className = 'pianoroll-bar';
            return el;
        });
        bars.forEach((bar, i) => {
            const el = this.barPool[i];
            el.style.left = percent(bar.at, frame.length);
            el.textContent = bar.label;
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
        sizePool(this.chordPool, chords.length, this.chordStrip, () => {
            const el = document.createElement('div');
            el.className = 'pianoroll-chord';
            const name = document.createElement('span');
            name.className = 'pianoroll-chord-name';
            el.appendChild(name);
            return el;
        });
        const barWidth = this.chordStrip.clientWidth / frame.length;
        chords.forEach((chord, i) => {
            const el = this.chordPool[i];
            const name = el.firstElementChild as HTMLSpanElement;
            // The chord keeps its whole extent, past the strip's edges if it
            // runs past them, so its name can slide along it.
            const left = chord.start * barWidth;
            const width = (chord.end - chord.start) * barWidth;
            el.style.left = `${left}px`;
            el.style.width = `${width}px`;
            el.dataset.time = chord.time;
            el.title = chord.name;
            // Measured again when the text or its weight changes.
            const look = `${chord.time}:${chord.name}`;
            if (name.dataset.look !== look) {
                name.textContent = chord.name;
                name.dataset.look = look;
                name.dataset.width = String(name.scrollWidth);
            }
            // The name rides the strip's left edge until the chord's end
            // pushes it off; one longer than the whole chord stays put and
            // is cut short.
            const room = width - CHORD_NAME_INSET;
            const slide = room - Number(name.dataset.width);
            name.style.transform =
                slide > 0
                    ? `translateX(${Math.min(Math.max(0, -left), slide)}px)`
                    : '';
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
