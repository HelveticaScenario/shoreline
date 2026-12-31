import type { editor } from 'monaco-editor';
import { describe, expect, it, vi } from 'vitest';
import type { PianorollDef } from '../../shared/dsl/pianorollTypes';
import type { ModelRanges } from '../app/modelAnchors';
import type { LastPianoroll } from '../app/pianoroll/pianorollCanvases';
import type { ScopeCanvases } from '../app/scopeCanvases';
import type { PaneReading } from '../app/scopeReading';
import type { ScopeView } from '../types/editor';
import { pianorollPicture } from './pianorollPicture';
import { ScopeBlocks } from './scopeBlocks';
import { ScopeReadouts } from './scopeReadouts';

vi.mock('./pianorollPicture', () => ({
    pianorollPicture: vi.fn(() => ({ height: () => 0, paint: () => {} })),
}));

const model = {} as editor.ITextModel;
const ranges = {
    getRange: () => ({ endLineNumber: 1, isEmpty: () => false }),
    model,
} as unknown as ModelRanges;

const roll = (key: string): ScopeView => ({
    decorationIndex: 0,
    file: 'a',
    key,
    pianoroll: {} as PianorollDef,
});

describe('ScopeBlocks', () => {
    it("keeps a roll's last frame until the running patch draws one", () => {
        const drawn = new Map<string, LastPianoroll>();
        const blocks = new ScopeBlocks({
            lastRoll: (key: string) => drawn.get(key),
            setViews: () => drawn.clear(),
        } as unknown as ScopeCanvases);
        const shown = () => {
            blocks.blocksIn(model);
            return vi.mocked(pianorollPicture).mock.lastCall![1];
        };
        const first = {} as LastPianoroll;
        const second = {} as LastPianoroll;

        blocks.setViews([roll('a')], ranges);
        expect(shown()).toBeUndefined();
        drawn.set('a', first);
        blocks.setViews([roll('a')], ranges);
        blocks.setViews([roll('a')], ranges);
        expect(shown()).toBe(first);
        drawn.set('a', second);
        expect(shown()).toBe(second);
        blocks.setViews([roll('b')], ranges);
        expect(shown()).toBeUndefined();
    });
});

describe('ScopeReadouts', () => {
    it('counts a frame once, however often it is painted', () => {
        vi.useFakeTimers();
        const { chord } = new ScopeReadouts();
        const reading = (chordName: string) =>
            ({
                chordName,
                lanes: [{ data: new Float32Array(1) }],
            }) as unknown as PaneReading;
        expect(chord.read(reading('Cmaj'))).toBe('Cmaj');
        vi.advanceTimersByTime(1000);
        const glitch = reading('Am');
        expect(chord.read(glitch)).toBe('Cmaj');
        expect(chord.read(glitch)).toBe('Cmaj');
        expect(chord.read(reading('Am'))).toBe('Am');
        vi.useRealTimers();
    });
});
