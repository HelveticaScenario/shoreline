import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import { lowerPatch } from '../lowerPatch';

const lower = (source: string) => lowerPatch(ts, source);
const bodyOf = (source: string) => {
    const lowered = lower(source);
    return lowered.text.slice(0, lowered.bodyLength);
};

describe('lowerPatch', () => {
    test('a patch without labels or bindings is itself', () => {
        const source = "const a = $sine('c3')\na.scope()";
        expect(lower(source)).toMatchObject({
            bodyLength: source.length,
            errors: [],
            text: source,
        });
    });

    test('a label hands its signal to its track', () => {
        expect(bodyOf("bass: $saw('c2')\nlead$2: $sine('c4');")).toBe(
            "bass: __track(0, $saw('c2'))\nlead$2: __track(1, $sine('c4'));",
        );
    });

    test('bindings are hoisted before the label reads them', () => {
        expect(bodyOf('bass$2: $saw(n := $`c2`).amp($perc(n))')).toBe(
            'const n = $`c2`;\nbass$2: __track(0, $saw(n).amp($perc(n)))',
        );
    });

    test('the declarations follow the body for the checker alone', () => {
        const lowered = lower("drums: $group()\nkick$drums: $sine('c1')");
        const declarations = lowered.text.slice(lowered.bodyLength);
        expect(declarations).toContain("kick: ($sine('c1'))");
        expect(declarations).toContain(
            "declare const kick: __TrackBinding<ReturnType<typeof __tracks>['kick']>;",
        );
        expect(declarations).toContain('\n;drums;');
        expect(declarations).toContain('declare function __track(');
        expect(declarations).toContain('type __TrackBinding<T> =');
    });

    test('a patch without tracks declares nothing after its body', () => {
        const lowered = lower("const a = $sine('c4')");
        expect(lowered.text.slice(lowered.bodyLength)).toBe('');
    });

    test('every run copies the patch or is written for it', () => {
        const source =
            "S_bass$drums: $saw(n: Pattern := $('c2'))\ndrums: $group()";
        const { segments, text } = lower(source);
        expect(segments.reduce((n, s) => n + s.length, 0)).toBe(text.length);
        for (const s of segments) {
            if (s.source !== null) {
                expect(text.slice(s.start, s.start + s.length)).toBe(
                    source.slice(s.source, s.source + s.length),
                );
            }
        }
    });

    test('a track is read where the patch writes it', () => {
        const source = '$sine(a := 1)\nS_bass: $saw(a)';
        const { tracks, text } = lower(source);
        const [track] = tracks;
        expect(source.slice(track.labelStart, track.labelEnd)).toBe('S_bass');
        expect(text.slice(track.bodyLabelStart)).toMatch(/^S_bass: __track/);
        expect(text.slice(track.bodyValueStart)).toMatch(/^\$saw\(a\)/);
    });

    test('a label and its colon may span lines', () => {
        expect(bodyOf("bass\n:\n$saw('c2')")).toBe(
            "bass\n:\n__track(0, $saw('c2'))",
        );
    });

    test('label and binding errors are the patch’s, in order', () => {
        const source =
            '$sine(1)\nwhile (a := 1) {}\nnested: { inner: $saw(1) }';
        expect(
            lower(source).errors.map((e) => [
                source.slice(e.start, e.end),
                e.kind,
            ]),
        ).toEqual([
            ['a := 1', 'binding'],
            ['nested', 'track'],
            ['inner', 'track'],
        ]);
    });
});
