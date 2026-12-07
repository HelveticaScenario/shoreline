import { describe, expect, test } from 'vitest';
import { runPatch } from '../../../main/dsl/__tests__/runPatch';
import { applyEdit } from '../../textEdit';
import { editScopeConfig } from '../scopeSourceEdit';
import { CODE_STYLE as layout } from './codeStyle';

function offsetOf(source: string, needle: string): number {
    const idx = source.indexOf(needle);
    if (idx < 0) {
        throw new Error(`needle ${needle} not found`);
    }
    return idx;
}

describe('editScopeConfig: height', () => {
    test('adds a config object with height to bare .scope()', () => {
        const src = "out: $sine('c4').scope()";
        const edit = editScopeConfig(
            src,
            offsetOf(src, 'scope'),
            { height: 140 },
            layout,
        );
        expect(edit).not.toBeNull();
        expect(applyEdit(src, edit!)).toBe(
            "out: $sine('c4').scope({ height: 140 })",
        );
    });

    test('appends height to an existing config object', () => {
        const src = "out: $sine('c4').scope({ range: [-5, 5] })";
        const edit = editScopeConfig(
            src,
            offsetOf(src, 'scope'),
            { height: 160 },
            layout,
        );
        expect(edit).not.toBeNull();
        expect(applyEdit(src, edit!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], height: 160 })",
        );
    });

    test('updates an existing height literal in place without touching other options', () => {
        const src =
            "out: $sine('c4').scope({ range: [-5, 5], height: 120, split: 'vertical' })";
        const edit = editScopeConfig(
            src,
            offsetOf(src, 'scope'),
            { height: 200 },
            layout,
        );
        expect(edit).not.toBeNull();
        expect(applyEdit(src, edit!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], height: 200, split: 'vertical' })",
        );
    });

    test('returns null when height already matches or uses a non-literal expression', () => {
        const same = "out: $sine('c4').scope({ height: 140 })";
        expect(
            editScopeConfig(
                same,
                offsetOf(same, 'scope'),
                { height: 140 },
                layout,
            ),
        ).toBeNull();

        const varHeight =
            "const h = 140\nout: $sine('c4').scope({ height: h })";
        expect(
            editScopeConfig(
                varHeight,
                offsetOf(varHeight, 'scope'),
                { height: 180 },
                layout,
            ),
        ).toBeNull();

        const varCfg = "const cfg = {}\nout: $sine('c4').scope(cfg)";
        expect(
            editScopeConfig(
                varCfg,
                offsetOf(varCfg, 'scope'),
                { height: 180 },
                layout,
            ),
        ).toBeNull();
    });

    test('works on track labels, inline bindings, and rounds fractional heights', () => {
        const src = 'lead$2: $saw(seq := $`c3 e3`).track({ gain: 2 }).scope()';
        const edit = editScopeConfig(
            src,
            offsetOf(src, 'scope'),
            { height: 224.6 },
            layout,
        );
        expect(edit).not.toBeNull();
        expect(applyEdit(src, edit!)).toBe(
            'lead$2: $saw(seq := $`c3 e3`).track({ gain: 2 }).scope({ height: 225 })',
        );
    });

    test('resolves real captured sourceLocation from executePatchScript on line 1 and line 2', () => {
        const src = [
            "a: $sine('c4').scope()",
            "b: $saw('c3').scope({ trigger: false })",
        ].join('\n');
        const result = runPatch(src);
        const scopes = result.patch.scopes as Array<{
            sourceLocation?: { offset: number };
        }>;
        expect(scopes).toHaveLength(2);

        const edit1 = editScopeConfig(
            src,
            scopes[0].sourceLocation!.offset,
            { height: 150 },
            layout,
        );
        expect(edit1).not.toBeNull();
        expect(applyEdit(src, edit1!)).toContain(
            "a: $sine('c4').scope({ height: 150 })",
        );

        const edit2 = editScopeConfig(
            src,
            scopes[1].sourceLocation!.offset,
            { height: 180 },
            layout,
        );
        expect(edit2).not.toBeNull();
        expect(applyEdit(src, edit2!)).toContain(
            "b: $saw('c3').scope({ trigger: false, height: 180 })",
        );
    });
});

describe('editScopeConfig: timebase and atomic patches', () => {
    test('inserts and updates numeric and musical timebase literals cleanly', () => {
        const bare = "out: $sine('c4').scope()";
        const added = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { timebase: 50 },
            layout,
        );
        expect(applyEdit(bare, added!)).toBe(
            "out: $sine('c4').scope({ timebase: 50 })",
        );

        const existing =
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 50 })";
        const updatedBar = editScopeConfig(
            existing,
            offsetOf(existing, 'scope'),
            { timebase: 'bar' },
            layout,
        );
        expect(applyEdit(existing, updatedBar!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 'bar' })",
        );

        const barSrc =
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 'bar' })";
        const updatedNum = editScopeConfig(
            barSrc,
            offsetOf(barSrc, 'scope'),
            { timebase: 200 },
            layout,
        );
        expect(applyEdit(barSrc, updatedNum!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 200 })",
        );
    });

    test('clamps sub-millisecond values to >= 1 and respects layout.quote', () => {
        const bare = "out: $sine('c4').scope()";
        const clamped = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { timebase: 0.01 },
            layout,
        );
        expect(applyEdit(bare, clamped!)).toBe(
            "out: $sine('c4').scope({ timebase: 1 })",
        );

        const doubleQuoteLayout = { ...layout, quote: '"' as const };
        const quoted = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { timebase: 'bar', trigger: 'single' },
            doubleQuoteLayout,
        );
        expect(applyEdit(bare, quoted!)).toBe(
            'out: $sine(\'c4\').scope({ timebase: "bar", trigger: "single" })',
        );
    });

    test('applies removals before additions as one atomic edit', () => {
        const src =
            "out: $stereo($sine('c4'), $sine('g4')).scope({ split: 'stereo', triggerSource: 'L' })";
        const edit = editScopeConfig(
            src,
            offsetOf(src, 'scope'),
            { trigger: false, triggerSource: null },
            layout,
        );
        expect(applyEdit(src, edit!)).toBe(
            "out: $stereo($sine('c4'), $sine('g4')).scope({ split: 'stereo' })",
        );
    });
});

describe('editScopeConfig: triggerSource', () => {
    test('inserts, updates, and removes triggerSource literals cleanly', () => {
        const bare = "out: $stereo($sine('c3'), $sine('g3')).scope()";
        const added = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { triggerSource: 'L' },
            layout,
        );
        expect(applyEdit(bare, added!)).toBe(
            "out: $stereo($sine('c3'), $sine('g3')).scope({ triggerSource: 'L' })",
        );

        const existing =
            "out: $stereo($saw(['c3', 'e3']), $sine(['g3', 'b3'])).scope({ split: 'stereo', triggerSource: [0, 'L'] })";
        const updated = editScopeConfig(
            existing,
            offsetOf(existing, 'scope'),
            { triggerSource: [1, 'R'] },
            layout,
        );
        expect(applyEdit(existing, updated!)).toBe(
            "out: $stereo($saw(['c3', 'e3']), $sine(['g3', 'b3'])).scope({ split: 'stereo', triggerSource: [1, 'R'] })",
        );

        const removed = editScopeConfig(
            existing,
            offsetOf(existing, 'scope'),
            { triggerSource: null },
            layout,
        );
        expect(applyEdit(existing, removed!)).toBe(
            "out: $stereo($saw(['c3', 'e3']), $sine(['g3', 'b3'])).scope({ split: 'stereo' })",
        );

        const only =
            "out: $stereo($sine('c3'), $sine('g3')).scope({ triggerSource: 'R' })";
        const collapsed = editScopeConfig(
            only,
            offsetOf(only, 'scope'),
            { triggerSource: null },
            layout,
        );
        expect(applyEdit(only, collapsed!)).toBe(
            "out: $stereo($sine('c3'), $sine('g3')).scope()",
        );
    });
});

describe('editScopeConfig: range', () => {
    test('inserts and rewrites bipolar and unipolar range literals cleanly', () => {
        const bare = "out: $sine('c4').scope()";
        const added = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { range: [0, 5] },
            layout,
        );
        expect(applyEdit(bare, added!)).toBe(
            "out: $sine('c4').scope({ range: [0, 5] })",
        );

        const existing =
            "out: $sine('c4').scope({ timebase: 20, range: [-5, 5] })";
        const updated = editScopeConfig(
            existing,
            offsetOf(existing, 'scope'),
            { range: [-10, 10] },
            layout,
        );
        expect(applyEdit(existing, updated!)).toBe(
            "out: $sine('c4').scope({ timebase: 20, range: [-10, 10] })",
        );
    });
});

describe('editScopeConfig: trigger', () => {
    test('toggles trigger: true and cleans up when returning to default ROLL', () => {
        const bare = "out: $sine('c4').scope()";
        const enabled = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { trigger: true },
            layout,
        );
        expect(applyEdit(bare, enabled!)).toBe(
            "out: $sine('c4').scope({ trigger: true })",
        );

        const withTrig = "out: $sine('c4').scope({ trigger: true })";
        const numeric = editScopeConfig(
            withTrig,
            offsetOf(withTrig, 'scope'),
            { trigger: 2.25 },
            layout,
        );
        expect(applyEdit(withTrig, numeric!)).toBe(
            "out: $sine('c4').scope({ trigger: 2.25 })",
        );

        const disabled = editScopeConfig(
            withTrig,
            offsetOf(withTrig, 'scope'),
            { trigger: false },
            layout,
        );
        expect(applyEdit(withTrig, disabled!)).toBe("out: $sine('c4').scope()");

        const withSource =
            "out: $stereo($sine('c3'), $sine('g3')).scope({ split: 'stereo', triggerSource: 'L' })";
        const disabledWithSource = editScopeConfig(
            withSource,
            offsetOf(withSource, 'scope'),
            { trigger: false },
            layout,
        );
        expect(applyEdit(withSource, disabledWithSource!)).toBe(
            [
                "out: $stereo($sine('c3'), $sine('g3')).scope({",
                "    split: 'stereo',",
                "    triggerSource: 'L',",
                '    trigger: false,',
                '})',
            ].join('\n'),
        );
    });

    test('writes and rewrites single-shot trigger: single and [single, volts]', () => {
        const withTrig = "out: $sine('c4').scope({ trigger: true })";
        const toSingle = editScopeConfig(
            withTrig,
            offsetOf(withTrig, 'scope'),
            { trigger: 'single' },
            layout,
        );
        expect(applyEdit(withTrig, toSingle!)).toBe(
            "out: $sine('c4').scope({ trigger: 'single' })",
        );

        const singleSrc = "out: $sine('c4').scope({ trigger: 'single' })";
        const withThresh = editScopeConfig(
            singleSrc,
            offsetOf(singleSrc, 'scope'),
            { trigger: ['single', 1.5] },
            layout,
        );
        expect(applyEdit(singleSrc, withThresh!)).toBe(
            "out: $sine('c4').scope({ trigger: ['single', 1.5] })",
        );

        const tupleSrc = "out: $sine('c4').scope({ trigger: ['single', 1.5] })";
        const backToTrig = editScopeConfig(
            tupleSrc,
            offsetOf(tupleSrc, 'scope'),
            { trigger: 1.5 },
            layout,
        );
        expect(applyEdit(tupleSrc, backToTrig!)).toBe(
            "out: $sine('c4').scope({ trigger: 1.5 })",
        );

        const backToRoll = editScopeConfig(
            tupleSrc,
            offsetOf(tupleSrc, 'scope'),
            { trigger: false },
            layout,
        );
        expect(applyEdit(tupleSrc, backToRoll!)).toBe(
            "out: $sine('c4').scope()",
        );
    });

    test('handles trailing commas, comments, backtick quotes, and non-literal props safely', () => {
        // Trailing comma after sole object argument collapses cleanly to .scope()
        const trailingComma =
            "out: $sine('c4').scope(\n  {\n    trigger: true,\n  },\n)";
        const collapsed = editScopeConfig(
            trailingComma,
            offsetOf(trailingComma, 'scope'),
            { trigger: false },
            layout,
        );
        expect(applyEdit(trailingComma, collapsed!)).toBe(
            "out: $sine('c4').scope()",
        );

        // Comments around the config object survive removing its last prop
        for (const src of [
            "out: $sine('c4').scope(/* keep */ { trigger: true })",
            "out: $sine('c4').scope({ trigger: true } /* keep */)",
            "out: $sine('c4').scope({ trigger: true }, // keep\n)",
        ]) {
            const removed = editScopeConfig(
                src,
                offsetOf(src, 'scope'),
                { trigger: false },
                layout,
            );
            const after = applyEdit(src, removed!);
            expect(after).toContain('keep');
            expect(after).not.toContain('trigger');
        }

        // Non-literal and shorthand properties are never silently deleted
        const dynamicTrig =
            "const t = true\nout: $sine('c4').scope({ trigger: t })";
        expect(
            editScopeConfig(
                dynamicTrig,
                offsetOf(dynamicTrig, 'scope'),
                { trigger: false },
                layout,
            ),
        ).toBeNull();
        const shorthand =
            "const trigger = true\nout: $sine('c4').scope({ trigger })";
        expect(
            editScopeConfig(
                shorthand,
                offsetOf(shorthand, 'scope'),
                { trigger: false },
                layout,
            ),
        ).toBeNull();

        // Trailing comment on previous property is preserved when removing last prop
        const withComment =
            "out: $sine('c4').scope({\n  timebase: 20, // fast\n  trigger: true,\n})";
        const trimmed = editScopeConfig(
            withComment,
            offsetOf(withComment, 'scope'),
            { trigger: false },
            layout,
        );
        const afterComment = applyEdit(withComment, trimmed!);
        expect(afterComment).toContain('// fast');
        expect(afterComment).not.toContain('trigger');

        // Backtick template literals are rewritable
        const backtick =
            "out: $sine('c4').scope({ trigger: `single`, triggerSource: `L` })";
        const updatedTrig = editScopeConfig(
            backtick,
            offsetOf(backtick, 'scope'),
            { trigger: 0.5 },
            layout,
        );
        expect(applyEdit(backtick, updatedTrig!)).toBe(
            "out: $sine('c4').scope({ trigger: 0.5, triggerSource: `L` })",
        );
        const updatedSrc = editScopeConfig(
            backtick,
            offsetOf(backtick, 'scope'),
            { triggerSource: 'R' },
            layout,
        );
        expect(applyEdit(backtick, updatedSrc!)).toBe(
            "out: $sine('c4').scope({ trigger: `single`, triggerSource: 'R' })",
        );
    });
});
