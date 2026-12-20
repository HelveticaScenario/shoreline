// @vitest-environment jsdom
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { TransportSnapshot } from '../../../shared/ipcTypes';
import { songLines } from '../../../shared/song/songLines';
import { STOPPED_SONG, type SongState } from '../../../shared/song/songTypes';
import { realTextModel } from '../../app/__tests__/textModel';
import { setTransport } from '../../app/transportStore';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { previewableCues, SongLineMarks } from '../songLineMarks';

const SCRIPT = [
    'export async function arrange() {',
    "    await cue('intro', { bars: 8 });",
    "    await cue({ bass: 'drop', drums: 'intro' }, { bars: 8 });",
    '    await cue(pick(), { bars: 4 });',
    "    queue('fill');",
    '}',
    '',
].join('\n');

const GLYPH_MARGIN = 2;
const EXACT = 0;

class Range {
    constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
        readonly endLineNumber: number,
        readonly endColumn: number,
    ) {}
}

const monaco = {
    editor: {
        ContentWidgetPositionPreference: { EXACT },
        EditorOption: { lineHeight: 75 },
        MouseTargetType: { CONTENT_TEXT: 6, GUTTER_GLYPH_MARGIN: GLYPH_MARGIN },
        OverviewRulerLane: { Left: 1 },
    },
    Range,
} as unknown as Monaco;

/** An editor over a real model of `text`, keeping what its marks set. */
function fakeEditor(text = SCRIPT) {
    const live = realTextModel(text);
    const collections: editor.IModelDeltaDecoration[][] = [];
    const sets: number[] = [];
    const widgets = new Set<editor.IContentWidget>();
    const layouts = vi.fn();
    const mouse = new Set<(event: editor.IEditorMouseEvent) => void>();
    const ed = {
        addContentWidget: (widget: editor.IContentWidget) =>
            widgets.add(widget),
        createDecorationsCollection: () => {
            const index = collections.push([]) - 1;
            sets.push(0);
            return {
                clear: () => {
                    collections[index] = [];
                },
                set: (next: editor.IModelDeltaDecoration[]) => {
                    collections[index] = next;
                    sets[index]++;
                },
            };
        },
        getLayoutInfo: () => ({ contentWidth: 400, verticalScrollbarWidth: 8 }),
        getModel: () => live.model,
        getOption: () => 18,
        layoutContentWidget: layouts,
        onDidChangeModelContent: (listener: () => void) =>
            live.model.onDidChangeContent(listener),
        onDidLayoutChange: () => ({ dispose: () => {} }),
        onMouseDown: (listener: (event: editor.IEditorMouseEvent) => void) => {
            mouse.add(listener);
            return { dispose: () => mouse.delete(listener) };
        },
        removeContentWidget: (widget: editor.IContentWidget) =>
            widgets.delete(widget),
    };
    const click = (type: number, lineNumber: number) =>
        mouse.forEach((listener) =>
            listener({
                target: { position: { column: 1, lineNumber }, type },
            } as unknown as editor.IEditorMouseEvent),
        );
    /** What the line marks show, one entry per decoration. */
    const lines = () =>
        collections[0].map(({ options, range }) => ({
            after: options.after?.content.trim() ?? null,
            className: options.className ?? options.linesDecorationsClassName,
            line: range.startLineNumber,
        }));
    const meter = () => {
        const [widget] = widgets;
        if (!widget) {
            return null;
        }
        const fill = widget.getDomNode().firstElementChild as HTMLElement;
        return {
            line: widget.getPosition()!.position!.lineNumber,
            transform: fill.style.transform,
            width: widget.getDomNode().style.width,
        };
    };
    return {
        click,
        ed: ed as unknown as editor.IStandaloneCodeEditor,
        glyphs: () => collections[1],
        layouts,
        lines,
        live,
        lineSets: () => sets[0],
        meter,
        mouse,
    };
}

const transport = (bar: number, barPhase = 0) =>
    setTransport({
        bar,
        barPhase,
        sessionBar: 0,
        sessionClockActive: false,
    } as TransportSnapshot);

const PLAYING: SongState = {
    ...STOPPED_SONG,
    cue: { at: 0, bars: 8, label: 'intro', launch: false, line: 2 },
    held: false,
    lines: songLines(SCRIPT),
    next: {
        at: 8,
        bars: 8,
        label: 'bass: drop, drums: intro',
        launch: false,
        line: 3,
    },
    patchPath: '/ws/live.sl',
    runId: 1,
    startBar: 0,
    status: 'playing',
    time: { next: null, now: { arranged: 0, rate: 1, song: 0 } },
};

let reducedMotion = false;
/** What listens to the reduced-motion query. */
const motionListeners = new Set<() => void>();
const marksOf = (fake: ReturnType<typeof fakeEditor>) =>
    new SongLineMarks(monaco, fake.ed, preview);
const preview = vi.fn();

beforeEach(() => {
    reducedMotion = false;
    motionListeners.clear();
    window.matchMedia = ((query: string) => ({
        addEventListener: (_type: string, listener: () => void) =>
            motionListeners.add(listener),
        get matches() {
            return reducedMotion && query.includes('reduce');
        },
        removeEventListener: (_type: string, listener: () => void) =>
            motionListeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    transport(2, 0.25);
});

afterEach(() => {
    setTransport(null);
    preview.mockReset();
});

describe('SongLineMarks', () => {
    test('washes the line that sounds with its bar, marks the next with where it starts, and fills a meter across the bar', () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show(PLAYING);
        expect(fake.lines()).toEqual([
            { after: 'bar 3 / 8', className: 'song-active-line', line: 2 },
            { after: 'next · bar 9', className: 'song-next-marker', line: 3 },
        ]);
        expect(fake.meter()).toEqual({
            line: 2,
            transform: 'scaleX(0.25)',
            width: '392px',
        });
        marks.dispose();
    });

    test('a poll moves the meter every time and the text only when the bar changes', () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show(PLAYING);
        const sets = fake.lineSets();
        transport(2, 0.5);
        transport(2, 0.75);
        expect(fake.lineSets()).toBe(sets);
        expect(fake.meter()?.transform).toBe('scaleX(0.75)');
        transport(3, 0.1);
        expect(fake.lineSets()).toBe(sets + 1);
        expect(fake.lines()[0].after).toBe('bar 4 / 8');
        marks.dispose();
    });

    test('says held while the arrangement stands still', () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show({
            ...PLAYING,
            held: true,
            time: {
                next: null,
                now: { arranged: 1, holds: 'before', rate: 0, song: 1 },
            },
        });
        expect(fake.lines()[0].after).toBe('bar 2 / 8 · held');
        marks.dispose();
    });

    test("follows the run's lines through edits made since it began", () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show(PLAYING);
        fake.live.type(0, '// my song\n');
        expect(fake.lines().map((l) => l.line)).toEqual([3, 4]);
        expect(fake.meter()?.line).toBe(3);
        expect(fake.layouts).toHaveBeenCalled();
        marks.show({
            ...PLAYING,
            lines: songLines(fake.live.text()),
            runId: 2,
        });
        expect(fake.lines().map((l) => l.line)).toEqual([2, 3]);
        marks.dispose();
    });

    test('marks nothing for a song of another patch, and the bare label before the song knows its start', () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show({ ...PLAYING, startBar: null });
        expect(fake.lines()[0]).toEqual({
            after: null,
            className: 'song-active-line',
            line: 2,
        });
        expect(fake.meter()).toBeNull();
        marks.show(PLAYING);
        expect(fake.meter()).not.toBeNull();
        marks.show(null);
        expect(fake.lines()).toEqual([]);
        expect(fake.meter()).toBeNull();
        marks.dispose();
    });

    test('under reduced motion only the bar text changes: no meter', () => {
        reducedMotion = true;
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show(PLAYING);
        expect(fake.meter()).toBeNull();
        transport(4);
        expect(fake.lines()[0].after).toBe('bar 5 / 8');
        expect(fake.meter()).toBeNull();
        marks.dispose();
    });

    test('hides the meter as soon as reduced motion is turned on, and stops listening once disposed', () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show(PLAYING);
        expect(fake.meter()).not.toBeNull();
        reducedMotion = true;
        motionListeners.forEach((listener) => listener());
        expect(fake.meter()).toBeNull();
        marks.dispose();
        expect(motionListeners.size).toBe(0);
    });

    test('a gutter button on each literal cue previews it; a computed one has none', () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            const fake = fakeEditor();
            const marks = marksOf(fake);
            expect(
                fake
                    .glyphs()
                    .map(({ options, range }) => [
                        range.startLineNumber,
                        options.glyphMarginClassName,
                    ]),
            ).toEqual([
                [2, 'song-preview-glyph'],
                [3, 'song-preview-glyph'],
                [5, 'song-preview-glyph'],
            ]);
            fake.click(GLYPH_MARGIN, 3);
            expect(preview).toHaveBeenLastCalledWith({
                label: 'bass: drop, drums: intro',
                line: 3,
                ref: { bass: 'drop', drums: 'intro' },
            });
            fake.click(GLYPH_MARGIN, 4);
            fake.click(6, 2);
            expect(preview).toHaveBeenCalledTimes(1);

            fake.live.type(0, '\n');
            vi.runAllTimers();
            expect(fake.glyphs().map((g) => g.range.startLineNumber)).toEqual([
                3, 4, 6,
            ]);
            marks.dispose();
            expect(fake.glyphs()).toEqual([]);
            expect(fake.mouse.size).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    test('stops following the transport once disposed', () => {
        const fake = fakeEditor();
        const marks = marksOf(fake);
        marks.show(PLAYING);
        marks.dispose();
        const sets = fake.lineSets();
        transport(5);
        expect(fake.lineSets()).toBe(sets);
        expect(fake.lines()).toEqual([]);
    });
});

describe('previewableCues', () => {
    test('offers the first literal cue of each line', () => {
        expect(previewableCues("cue('a'); queue('b');\ncue(x)\n")).toEqual([
            { label: 'a', line: 1, ref: 'a' },
        ]);
    });
});
