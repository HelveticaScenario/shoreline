import * as vm from 'node:vm';
import { describe, expect, test } from 'vitest';
import {
    ScriptTarget,
    SpanMap,
    SpanMapFeature,
    SpanMapKind,
} from 'typescript-7/ast';
import { API } from 'typescript-7/async';
import {
    LineIndex,
    RuntimePositionMapper,
    lowerShoreline,
    parseShoreline,
    projectOriginalPosition,
} from '@shoreline/lang';

/** Asserts SpanMap segment ordering, non-overlap, bounds, and verbatim text equality. */
function assertSpanMapInvariants(
    original: string,
    virtual: string,
    spanMap: SpanMap,
): void {
    let prevVirtualEnd = 0;
    for (const seg of spanMap.segments) {
        expect(seg.virtualStart).toBeGreaterThanOrEqual(prevVirtualEnd);
        expect(seg.virtualEnd).toBeGreaterThan(seg.virtualStart);
        expect(seg.virtualEnd).toBeLessThanOrEqual(virtual.length);
        expect(seg.originalStart).toBeGreaterThanOrEqual(0);
        expect(seg.originalEnd).toBeLessThanOrEqual(original.length);
        expect(seg.originalEnd).toBeGreaterThanOrEqual(seg.originalStart);
        if (seg.kind === SpanMapKind.Verbatim) {
            expect(seg.virtualEnd - seg.virtualStart).toBe(
                seg.originalEnd - seg.originalStart,
            );
            expect(virtual.slice(seg.virtualStart, seg.virtualEnd)).toBe(
                original.slice(seg.originalStart, seg.originalEnd),
            );
        }
        prevVirtualEnd = seg.virtualEnd;
    }
}

describe('lowerShoreline & SpanMap invariants', () => {
    const workedExample = [
        'const KEY = (octave?: number) => `a${octave}(dorian)`',
        '$setTempo(130)',
        '',
        'kick: $tr909.kick($`0 0 0 <0!3 [0 0]>`)',
        'bass$sc: $saw(seq := $`<0 4 9 2>`.scale(KEY(1))).amp($perc(seq))',
        'sc: $group().comp({ sidechain: kick }).track({ gain: 4.7 })',
        'verb: $bus().plate()',
        'lead: $sine(seq).track({ sends: [verb, 2] })',
    ].join('\n');

    test('check mode emits module header, ambient track decls, let+assign :=, and group ref', () => {
        const parsed = parseShoreline(workedExample);
        const lowered = lowerShoreline(parsed, 'check');
        expect(lowered.diagnostics).toEqual([]);
        assertSpanMapInvariants(workedExample, lowered.code, lowered.spanMap);

        expect(lowered.code).toContain('export {};');
        expect(lowered.code).toContain(
            'declare const kick: __SlTap<typeof __sl_t0>;',
        );
        expect(lowered.code).toContain(
            'declare const bass: __SlTap<typeof __sl_t1>;',
        );
        expect(lowered.code).toContain('let seq;\n');
        expect(lowered.code).toContain(
            'const __sl_t1 = __sl_track(1, "bass", { muted: false, soloed: false, group: sc }, $saw((seq = $`<0 4 9 2>`.scale(KEY(1)))).amp($perc(seq)))',
        );

        // Track name `bass` maps to `declare const bass`
        const bassOrig = workedExample.indexOf('bass$sc');
        const bassVirtual = projectOriginalPosition(
            lowered.spanMap,
            bassOrig,
            SpanMapFeature.Rename,
        );
        expect(bassVirtual).not.toBeNull();
        expect(lowered.code.slice(bassVirtual!, bassVirtual! + 4)).toBe('bass');

        // `$sc` suffix maps to `group: sc`
        const scSuffixOrig = workedExample.indexOf('$sc:') + 1;
        const scVirtual = projectOriginalPosition(
            lowered.spanMap,
            scSuffixOrig,
            SpanMapFeature.Definition,
        );
        expect(scVirtual).not.toBeNull();
        expect(lowered.code.slice(scVirtual!, scVirtual! + 2)).toBe('sc');

        // `seq` in `seq := ...` projects hover to `(seq = ...)` and definition to `let seq;`
        const seqOrig = workedExample.indexOf('seq :=');
        const seqHover = projectOriginalPosition(
            lowered.spanMap,
            seqOrig,
            SpanMapFeature.Hover,
        );
        const seqDef = projectOriginalPosition(
            lowered.spanMap,
            seqOrig,
            SpanMapFeature.Definition,
        );
        expect(seqHover).not.toBeNull();
        expect(seqDef).not.toBeNull();
        expect(seqHover).not.toBe(seqDef);
        expect(lowered.code.slice(seqDef! - 4, seqDef! + 4)).toBe('let seq;');
        expect(lowered.code.slice(seqHover! - 1, seqHover! + 6)).toBe(
            '(seq = ',
        );
    });

    test('runtime mode omits export {} and ambient declarations', () => {
        const parsed = parseShoreline(workedExample);
        const lowered = lowerShoreline(parsed, 'runtime');
        expect(lowered.code).not.toContain('export {}');
        expect(lowered.code).not.toContain('declare const');
        expect(lowered.code).toContain('__sl_track(0, "kick"');
        assertSpanMapInvariants(workedExample, lowered.code, lowered.spanMap);
    });

    test('handles braceless bodies, arrow expression bodies, typed :=, and short-circuit IIFEs', () => {
        const samples = [
            'if (x) $sine(a := 1)\nelse $saw(a := 2)',
            'const f = (n: number) => $sine(v: number := n).amp(v)',
            'const r = cond ? $sine(a := 1).amp(a) : $saw(2)',
            'const r2 = cond && $sine(a := 1)',
            'const r3 = x?.amp(a := 1)',
            'const nested = $sine(a := $lpf(b := $saw(1), 2)).amp(b)',
            "kick: $tr909.kick($'0 0'.fast(2))",
            'S__drums$2m: $saw(1)',
        ];
        for (const src of samples) {
            const parsed = parseShoreline(src);
            for (const mode of ['check', 'runtime'] as const) {
                const lowered = lowerShoreline(parsed, mode);
                assertSpanMapInvariants(src, lowered.code, lowered.spanMap);
            }
        }

        const branchLowered = lowerShoreline(
            parseShoreline('const r = cond ? $sine(a := 1).amp(a) : 0'),
            'runtime',
        );
        expect(branchLowered.code).toContain('(() => { let a;\nreturn ');
        expect(branchLowered.code).toContain('(a = 1)');
    });

    test('V8 stack trace maps through TS 7 transpileModule SourceMap + SpanMap back to .sl', async () => {
        const patch = [
            'const helper = (x: number): number => {',
            '    return x > 0 ? boom(y := x + 1) : 0',
            '}',
            'kick: helper(42)',
        ].join('\n');

        const parsed = parseShoreline(patch);
        const lowered = lowerShoreline(parsed, 'runtime');

        const api = new API();
        let jsCode: string;
        let sourceMapText: string | undefined;
        try {
            const transpiled = await api.transpileModule(lowered.code, {
                compilerOptions: {
                    erasableSyntaxOnly: true,
                    sourceMap: true,
                    target: ScriptTarget.ESNext,
                },
                fileName: 'patch.ts',
            });
            jsCode = transpiled.outputText;
            sourceMapText = transpiled.sourceMapText;
        } finally {
            await api.close();
        }

        expect(sourceMapText).toBeTruthy();

        const mapper = new RuntimePositionMapper({
            loweredCode: lowered.code,
            originalSource: patch,
            segments: lowered.segments,
            sourceMapText,
            trackCallSpans: lowered.trackCallSpans,
        });

        let caughtStack = '';
        const ctx = vm.createContext({
            __sl_track: (_i: number, _n: string, _o: unknown, v: unknown) => v,
            boom: () => {
                throw new Error('kaboom');
            },
        });
        try {
            new vm.Script(jsCode, { filename: 'patch.js' }).runInContext(ctx);
        } catch (err) {
            caughtStack = (err as Error).stack ?? '';
        }

        const match = /patch\.js:(\d+):(\d+)/.exec(caughtStack);
        expect(match).not.toBeNull();
        const jsLine = Number(match![1]);
        const jsCol = Number(match![2]);

        const mapped = mapper.mapRuntimePositionToPatch(jsLine, jsCol);
        expect(mapped).not.toBeNull();
        // `boom(y := x + 1)` is on line 2 of `patch`
        expect(mapped!.line).toBe(2);
        const origLines = new LineIndex(patch);
        const boomOffset = patch.indexOf('boom(');
        const boomPos = origLines.positionAt(boomOffset);
        expect(mapped!.column).toBe(boomPos.character + 1);
    });
});
