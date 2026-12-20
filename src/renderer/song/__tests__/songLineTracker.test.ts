import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { fuzzOptions } from '../../../main/song/__tests__/fuzzRuns';
import { songLines } from '../../../shared/song/songLines';
import { realTextModel } from '../../app/__tests__/textModel';
import { SongLineTracker } from '../songLineTracker';

const SCRIPT = [
    'export async function arrange() {',
    "    await cue('intro', { bars: 8 });",
    '    // the drop',
    "    await cue('drop', { bars: 16 });",
    "    queue('fill', { bars: 1 });",
    '}',
    '',
].join('\n');

const offsetOfLine = (text: string, line: number) =>
    text
        .split('\n')
        .slice(0, line - 1)
        .join('\n').length + (line > 1 ? 1 : 0);

/** A tracker of run 1 of `run`, over a model holding `text`. */
function tracked(text = SCRIPT, run = text) {
    const live = realTextModel(text);
    const tracker = new SongLineTracker(live.model);
    tracker.follow(1, songLines(run));
    return { live, tracker };
}

describe('SongLineTracker', () => {
    test('maps lines one to one before any edit', () => {
        const { tracker } = tracked();
        expect([1, 2, 3, 4, 5, 6].map((l) => tracker.lineOf(l))).toEqual([
            1, 2, 3, 4, 5, 6,
        ]);
    });

    test('moves cue lines with lines added and removed above them', () => {
        const { live, tracker } = tracked();
        live.type(
            offsetOfLine(SCRIPT, 2),
            '    // count in\n    // and again\n',
        );
        expect(tracker.lineOf(2)).toBe(4);
        expect(tracker.lineOf(4)).toBe(6);
        expect(tracker.lineOf(3)).toBe(5);
        live.type(0, '', offsetOfLine(live.text(), 3));
        expect(tracker.lineOf(2)).toBe(2);
        expect(tracker.lineOf(4)).toBe(4);
    });

    test('keeps a cue line through edits inside it, Enter at its start moving it down and at its end not', () => {
        const { live, tracker } = tracked();
        const start = offsetOfLine(SCRIPT, 4);
        live.type(start + "    await cue('drop".length, '-b');
        expect(tracker.lineOf(4)).toBe(4);
        live.type(start, '\n');
        expect(tracker.lineOf(4)).toBe(5);
        const end = offsetOfLine(live.text(), 6) - 1;
        live.type(end, '\n');
        expect(tracker.lineOf(4)).toBe(5);
        expect(tracker.lineOf(5)).toBe(7);
    });

    test('loses a cue line whose text is deleted', () => {
        const { live, tracker } = tracked();
        live.type(offsetOfLine(SCRIPT, 4), '', offsetOfLine(SCRIPT, 5));
        expect(tracker.lineOf(4)).toBeNull();
        expect(tracker.lineOf(5)).toBe(4);
    });

    test('a new run tracks the lines of the script it read', () => {
        const { live, tracker } = tracked();
        live.type(0, '// song\n');
        expect(tracker.lineOf(2)).toBe(3);
        tracker.follow(1, songLines(live.text()));
        expect(tracker.lineOf(2)).toBe(3);
        tracker.follow(2, songLines(live.text()));
        expect(tracker.lineOf(3)).toBe(3);
        tracker.dispose();
        expect(live.model.getAllDecorations()).toEqual([]);
    });

    test("finds the run's lines in a script edited before the run was first seen", () => {
        const edited = `// count in\n// and again\n${SCRIPT.replace("cue('intro'", "cue('verse'")}`;
        const { tracker } = tracked(edited, SCRIPT);
        expect(tracker.lineOf(4)).toBe(6);
        expect(tracker.lineOf(5)).toBe(7);
        expect(tracker.lineOf(3)).toBe(5);
        expect(tracker.lineOf(2)).toBe(4);
    });

    test('leaves a disposed model alone', () => {
        const { live, tracker } = tracked();
        live.model.dispose();
        expect(tracker.lineOf(4)).toBeNull();
        expect(() => tracker.dispose()).not.toThrow();
    });

    test('every cue line follows random edits of other lines as the text does', async () => {
        await fc.assert(
            fc.property(
                fc.array(
                    fc.record({
                        at: fc.nat(),
                        lines: fc.integer({ max: 3, min: -2 }),
                    }),
                    { maxLength: 12 },
                ),
                (edits) => {
                    const { live, tracker } = tracked();
                    const marker = new Map([
                        [2, "cue('intro'"],
                        [4, "cue('drop'"],
                        [5, "queue('fill'"],
                    ]);
                    for (const { at, lines } of edits) {
                        const text = live.text();
                        const all = text.split('\n');
                        const cueLines = new Set(
                            all.flatMap((l, i) =>
                                /cue\(|queue\(/.test(l) ? [i + 1] : [],
                            ),
                        );
                        const others = all
                            .map((_, i) => i + 1)
                            .filter((l) => !cueLines.has(l));
                        const line = others[at % others.length];
                        const offset = offsetOfLine(text, line);
                        if (lines >= 0) {
                            live.type(offset, '// x\n'.repeat(lines));
                        } else if (line < all.length) {
                            live.type(offset, '', offsetOfLine(text, line + 1));
                        }
                    }
                    const now = live.text().split('\n');
                    for (const [line, text] of marker) {
                        const at = tracker.lineOf(line);
                        expect(at).not.toBeNull();
                        expect(now[at! - 1]).toContain(text);
                    }
                },
            ),
            fuzzOptions(100),
        );
    });
});
