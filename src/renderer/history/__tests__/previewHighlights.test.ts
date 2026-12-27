import { describe, expect, test } from 'vitest';
import { firstChangedLine, previewHighlights } from '../previewHighlights';

const LIVE = ["bass: $saw('c2').lpf(800)", "lead: $sine('c5')", ''].join('\n');

describe('previewHighlights', () => {
    test('marks nothing when the update is the buffer', () => {
        expect(previewHighlights(LIVE, LIVE)).toEqual([]);
    });

    test('marks a track only the update has, whole', () => {
        const update = `${LIVE}pad: $sine(\n  'c4',\n)\n`;
        expect(previewHighlights(LIVE, update)).toEqual([
            expect.objectContaining({
                ghost: null,
                group: 'unclaimed',
                hover: 'Not in the buffer',
                range: {
                    endColumn: 2,
                    endLineNumber: 5,
                    startColumn: 1,
                    startLineNumber: 3,
                },
            }),
        ]);
    });

    test('marks just the code that changed, with what the buffer has', () => {
        const update = LIVE.replace('800', '1200');
        const [highlight, ...rest] = previewHighlights(LIVE, update);
        expect(rest).toEqual([]);
        expect(highlight).toMatchObject({
            ghost: '800',
            isRemoved: false,
            range: {
                endColumn: update.indexOf('1200') + 5,
                endLineNumber: 1,
                startColumn: update.indexOf('1200') + 1,
                startLineNumber: 1,
            },
        });
        expect(highlight.title).toBe(
            'lpf argument differs from the buffer\n\nIn the buffer:\n\n800',
        );
    });

    test('shows a module only the buffer has where it would sit', () => {
        const update = LIVE.replace('.lpf(800)', '');
        expect(previewHighlights(LIVE, update)).toEqual([
            expect.objectContaining({ ghost: '.lpf(800)', isRemoved: true }),
        ]);
    });

    test('shows a track only the buffer has on a line of its own', () => {
        const update = "bass: $saw('c2').lpf(800)\n";
        const highlights = previewHighlights(LIVE, update);
        expect(highlights).toEqual([
            expect.objectContaining({
                afterLine: 1,
                ghost: "lead: $sine('c5')",
                title: "The buffer has lead\n\nIn the buffer:\n\nlead: $sine('c5')",
            }),
        ]);
    });

    test('leaves out type declarations, which make no sound', () => {
        expect(
            previewHighlights(
                `type Note = string\n${LIVE}`,
                `type Note = number\n${LIVE}`,
            ),
        ).toEqual([]);
    });

    test('marks everything against an empty buffer', () => {
        expect(previewHighlights('', LIVE)).toHaveLength(2);
    });
});

describe('firstChangedLine', () => {
    const firstIn = (update: string) =>
        firstChangedLine(previewHighlights(LIVE, update));

    test.each([
        ['nothing', LIVE, null],
        ['a change', LIVE.replace('c5', 'd5'), 2],
        ['an added track', `${LIVE}pad: $sine('c4')\n`, 3],
        ['a missing first track', "lead: $sine('c5')\n", 1],
        ['a missing last track', "bass: $saw('c2').lpf(800)\n", 1],
    ])('is that of %s', (_what, update, expected) => {
        expect(firstIn(update)).toBe(expected);
    });
});
