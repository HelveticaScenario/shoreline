import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { executePatchScript } from '../../../main/dsl/executor';
import { FIRST_LINE_COLUMN_OFFSET } from '../../../shared/dsl/spanTypes';
import { applyTextEdit } from '../../inlinePanel/sourceEdit';
import { codeStyleFromPrettier } from '../listEdits';
import {
    editScopeConfig,
    editScopeHeight,
    editScopeRange,
    editScopeTimebase,
    editScopeTrigger,
    editScopeTriggerSource,
} from '../scopeSourceEdit';

const layout = codeStyleFromPrettier({
    singleQuote: true,
    tabWidth: 4,
    trailingComma: 'all',
});

function offsetOf(source: string, needle: string): number {
    const idx = source.indexOf(needle);
    if (idx < 0) {
        throw new Error(`needle ${needle} not found`);
    }
    return idx;
}

function offsetFromLineCol(
    source: string,
    line: number,
    column: number,
): number {
    const lines = source.split('\n');
    let offset = 0;
    for (let i = 0; i < line - 1; i++) {
        offset += lines[i].length + 1;
    }
    return offset + (column - 1);
}

describe('editScopeHeight', () => {
    test('adds a config object with height to bare .scope()', () => {
        const src = "out: $sine('c4').scope()";
        const edit = editScopeHeight(src, offsetOf(src, 'scope'), 140, layout);
        expect(edit).not.toBeNull();
        expect(applyTextEdit(src, edit!)).toBe(
            "out: $sine('c4').scope({ height: 140 })",
        );
    });

    test('appends height to an existing config object', () => {
        const src = "out: $sine('c4').scope({ range: [-5, 5] })";
        const edit = editScopeHeight(src, offsetOf(src, 'scope'), 160, layout);
        expect(edit).not.toBeNull();
        expect(applyTextEdit(src, edit!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], height: 160 })",
        );
    });

    test('updates an existing height literal in place without touching other options', () => {
        const src =
            "out: $sine('c4').scope({ range: [-5, 5], height: 120, split: 'vertical' })";
        const edit = editScopeHeight(src, offsetOf(src, 'scope'), 200, layout);
        expect(edit).not.toBeNull();
        expect(applyTextEdit(src, edit!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], height: 200, split: 'vertical' })",
        );
    });

    test('returns null when height already matches or uses a non-literal expression', () => {
        const same = "out: $sine('c4').scope({ height: 140 })";
        expect(
            editScopeHeight(same, offsetOf(same, 'scope'), 140, layout),
        ).toBeNull();

        const varHeight =
            "const h = 140\nout: $sine('c4').scope({ height: h })";
        expect(
            editScopeHeight(
                varHeight,
                offsetOf(varHeight, 'scope'),
                180,
                layout,
            ),
        ).toBeNull();

        const varCfg = "const cfg = {}\nout: $sine('c4').scope(cfg)";
        expect(
            editScopeHeight(varCfg, offsetOf(varCfg, 'scope'), 180, layout),
        ).toBeNull();
    });

    test('works on track labels, inline bindings, and clamps out-of-range heights', () => {
        const src = 'lead$2: $saw(seq := $`c3 e3`).track({ gain: 2 }).scope()';
        const edit = editScopeHeight(src, offsetOf(src, 'scope'), 999, layout);
        expect(edit).not.toBeNull();
        expect(applyTextEdit(src, edit!)).toBe(
            'lead$2: $saw(seq := $`c3 e3`).track({ gain: 2 }).scope({ height: 400 })',
        );
    });

    test('resolves real captured sourceLocation from executePatchScript on line 1 and line 2', () => {
        const src = [
            "a: $sine('c4').scope()",
            "b: $saw('c3').scope({ trigger: false })",
        ].join('\n');
        const result = executePatchScript(src, schemas, {
            sampleRate: 48_000,
            workspaceRoot: '/workspace',
        });
        const scopes = result.patch.scopes as Array<{
            sourceLocation?: { line: number; column: number };
        }>;
        expect(scopes).toHaveLength(2);

        const loc1 = scopes[0].sourceLocation!;
        const anchor1 = offsetFromLineCol(
            src,
            loc1.line,
            loc1.line === 1
                ? loc1.column - FIRST_LINE_COLUMN_OFFSET
                : loc1.column,
        );
        const edit1 = editScopeHeight(src, anchor1, 150, layout);
        expect(edit1).not.toBeNull();
        expect(applyTextEdit(src, edit1!)).toContain(
            "a: $sine('c4').scope({ height: 150 })",
        );

        const loc2 = scopes[1].sourceLocation!;
        const anchor2 = offsetFromLineCol(
            src,
            loc2.line,
            loc2.line === 1
                ? loc2.column - FIRST_LINE_COLUMN_OFFSET
                : loc2.column,
        );
        const edit2 = editScopeHeight(src, anchor2, 180, layout);
        expect(edit2).not.toBeNull();
        expect(applyTextEdit(src, edit2!)).toContain(
            "b: $saw('c3').scope({ trigger: false, height: 180 })",
        );
    });
});

describe('editScopeTimebase', () => {
    test('inserts and updates numeric and musical timebase literals cleanly', () => {
        const bare = "out: $sine('c4').scope()";
        const added = editScopeTimebase(
            bare,
            offsetOf(bare, 'scope'),
            50,
            layout,
        );
        expect(applyTextEdit(bare, added!)).toBe(
            "out: $sine('c4').scope({ timebase: 50 })",
        );

        const existing =
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 50 })";
        const updatedBar = editScopeTimebase(
            existing,
            offsetOf(existing, 'scope'),
            'bar',
            layout,
        );
        expect(applyTextEdit(existing, updatedBar!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 'bar' })",
        );

        const barSrc =
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 'bar' })";
        const updatedNum = editScopeTimebase(
            barSrc,
            offsetOf(barSrc, 'scope'),
            200,
            layout,
        );
        expect(applyTextEdit(barSrc, updatedNum!)).toBe(
            "out: $sine('c4').scope({ range: [-5, 5], timebase: 200 })",
        );
    });

    test('clamps sub-millisecond values to >= 1 and respects layout.quote', () => {
        const bare = "out: $sine('c4').scope()";
        const clamped = editScopeTimebase(
            bare,
            offsetOf(bare, 'scope'),
            0.01,
            layout,
        );
        expect(applyTextEdit(bare, clamped!)).toBe(
            "out: $sine('c4').scope({ timebase: 1 })",
        );

        const doubleQuoteLayout = { ...layout, quote: '"' as const };
        const quoted = editScopeConfig(
            bare,
            offsetOf(bare, 'scope'),
            { timebase: 'bar', trigger: 'single' },
            doubleQuoteLayout,
        );
        expect(applyTextEdit(bare, quoted!)).toBe(
            'out: $sine(\'c4\').scope({ timebase: "bar", trigger: "single" })',
        );
    });

    test('editScopeConfig applies removals before additions as one atomic edit', () => {
        const src =
            "out: $stereo($sine('c4'), $sine('g4')).scope({ split: 'stereo', triggerSource: 'L' })";
        const edit = editScopeConfig(
            src,
            offsetOf(src, 'scope'),
            { trigger: false, triggerSource: null },
            layout,
        );
        expect(applyTextEdit(src, edit!)).toBe(
            "out: $stereo($sine('c4'), $sine('g4')).scope({ split: 'stereo' })",
        );
    });
});

describe('editScopeTriggerSource', () => {
    test('inserts, updates, and removes triggerSource literals cleanly', () => {
        const bare = "out: $stereo($sine('c3'), $sine('g3')).scope()";
        const added = editScopeTriggerSource(
            bare,
            offsetOf(bare, 'scope'),
            "'L'",
            layout,
        );
        expect(applyTextEdit(bare, added!)).toBe(
            "out: $stereo($sine('c3'), $sine('g3')).scope({ triggerSource: 'L' })",
        );

        const existing =
            "out: $stereo($saw(['c3', 'e3']), $sine(['g3', 'b3'])).scope({ split: 'stereo', triggerSource: [0, 'L'] })";
        const updated = editScopeTriggerSource(
            existing,
            offsetOf(existing, 'scope'),
            "[1, 'R']",
            layout,
        );
        expect(applyTextEdit(existing, updated!)).toBe(
            "out: $stereo($saw(['c3', 'e3']), $sine(['g3', 'b3'])).scope({ split: 'stereo', triggerSource: [1, 'R'] })",
        );

        const removed = editScopeTriggerSource(
            existing,
            offsetOf(existing, 'scope'),
            null,
            layout,
        );
        expect(applyTextEdit(existing, removed!)).toBe(
            "out: $stereo($saw(['c3', 'e3']), $sine(['g3', 'b3'])).scope({ split: 'stereo' })",
        );

        const only =
            "out: $stereo($sine('c3'), $sine('g3')).scope({ triggerSource: 'R' })";
        const collapsed = editScopeTriggerSource(
            only,
            offsetOf(only, 'scope'),
            null,
            layout,
        );
        expect(applyTextEdit(only, collapsed!)).toBe(
            "out: $stereo($sine('c3'), $sine('g3')).scope()",
        );
    });
});

describe('editScopeRange', () => {
    test('inserts and rewrites bipolar and unipolar range literals cleanly', () => {
        const bare = "out: $sine('c4').scope()";
        const added = editScopeRange(
            bare,
            offsetOf(bare, 'scope'),
            [0, 5],
            layout,
        );
        expect(applyTextEdit(bare, added!)).toBe(
            "out: $sine('c4').scope({ range: [0, 5] })",
        );

        const existing =
            "out: $sine('c4').scope({ timebase: 20, range: [-5, 5] })";
        const updated = editScopeRange(
            existing,
            offsetOf(existing, 'scope'),
            [-10, 10],
            layout,
        );
        expect(applyTextEdit(existing, updated!)).toBe(
            "out: $sine('c4').scope({ timebase: 20, range: [-10, 10] })",
        );
    });
});

describe('editScopeTrigger', () => {
    test('toggles trigger: true and cleans up when returning to default ROLL', () => {
        const bare = "out: $sine('c4').scope()";
        const enabled = editScopeTrigger(
            bare,
            offsetOf(bare, 'scope'),
            true,
            layout,
        );
        expect(applyTextEdit(bare, enabled!)).toBe(
            "out: $sine('c4').scope({ trigger: true })",
        );

        const withTrig = "out: $sine('c4').scope({ trigger: true })";
        const numeric = editScopeTrigger(
            withTrig,
            offsetOf(withTrig, 'scope'),
            2.25,
            layout,
        );
        expect(applyTextEdit(withTrig, numeric!)).toBe(
            "out: $sine('c4').scope({ trigger: 2.25 })",
        );

        const disabled = editScopeTrigger(
            withTrig,
            offsetOf(withTrig, 'scope'),
            false,
            layout,
        );
        expect(applyTextEdit(withTrig, disabled!)).toBe(
            "out: $sine('c4').scope()",
        );

        const withSource =
            "out: $stereo($sine('c3'), $sine('g3')).scope({ split: 'stereo', triggerSource: 'L' })";
        const disabledWithSource = editScopeTrigger(
            withSource,
            offsetOf(withSource, 'scope'),
            false,
            layout,
        );
        expect(applyTextEdit(withSource, disabledWithSource!)).toBe(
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
        const toSingle = editScopeTrigger(
            withTrig,
            offsetOf(withTrig, 'scope'),
            'single',
            layout,
        );
        expect(applyTextEdit(withTrig, toSingle!)).toBe(
            "out: $sine('c4').scope({ trigger: 'single' })",
        );

        const singleSrc = "out: $sine('c4').scope({ trigger: 'single' })";
        const withThresh = editScopeTrigger(
            singleSrc,
            offsetOf(singleSrc, 'scope'),
            ['single', 1.5],
            layout,
        );
        expect(applyTextEdit(singleSrc, withThresh!)).toBe(
            "out: $sine('c4').scope({ trigger: ['single', 1.5] })",
        );

        const tupleSrc = "out: $sine('c4').scope({ trigger: ['single', 1.5] })";
        const backToTrig = editScopeTrigger(
            tupleSrc,
            offsetOf(tupleSrc, 'scope'),
            1.5,
            layout,
        );
        expect(applyTextEdit(tupleSrc, backToTrig!)).toBe(
            "out: $sine('c4').scope({ trigger: 1.5 })",
        );

        const backToRoll = editScopeTrigger(
            tupleSrc,
            offsetOf(tupleSrc, 'scope'),
            false,
            layout,
        );
        expect(applyTextEdit(tupleSrc, backToRoll!)).toBe(
            "out: $sine('c4').scope()",
        );
    });

    test('handles trailing commas, comments, backtick quotes, and non-literal props safely', () => {
        // Trailing comma after sole object argument collapses cleanly to .scope()
        const trailingComma =
            "out: $sine('c4').scope(\n  {\n    trigger: true,\n  },\n)";
        const collapsed = editScopeTrigger(
            trailingComma,
            offsetOf(trailingComma, 'scope'),
            false,
            layout,
        );
        expect(applyTextEdit(trailingComma, collapsed!)).toBe(
            "out: $sine('c4').scope()",
        );

        // Non-literal and shorthand properties are never silently deleted
        const dynamicTrig =
            "const t = true\nout: $sine('c4').scope({ trigger: t })";
        expect(
            editScopeTrigger(
                dynamicTrig,
                offsetOf(dynamicTrig, 'scope'),
                false,
                layout,
            ),
        ).toBeNull();
        const shorthand =
            "const trigger = true\nout: $sine('c4').scope({ trigger })";
        expect(
            editScopeTrigger(
                shorthand,
                offsetOf(shorthand, 'scope'),
                false,
                layout,
            ),
        ).toBeNull();

        // Trailing comment on previous property is preserved when removing last prop
        const withComment =
            "out: $sine('c4').scope({\n  timebase: 20, // fast\n  trigger: true,\n})";
        const trimmed = editScopeTrigger(
            withComment,
            offsetOf(withComment, 'scope'),
            false,
            layout,
        );
        const afterComment = applyTextEdit(withComment, trimmed!);
        expect(afterComment).toContain('// fast');
        expect(afterComment).not.toContain('trigger');

        // Backtick template literals are rewritable
        const backtick =
            "out: $sine('c4').scope({ trigger: `single`, triggerSource: `L` })";
        const updatedTrig = editScopeTrigger(
            backtick,
            offsetOf(backtick, 'scope'),
            0.5,
            layout,
        );
        expect(applyTextEdit(backtick, updatedTrig!)).toBe(
            "out: $sine('c4').scope({ trigger: 0.5, triggerSource: `L` })",
        );
        const updatedSrc = editScopeTriggerSource(
            backtick,
            offsetOf(backtick, 'scope'),
            "'R'",
            layout,
        );
        expect(applyTextEdit(backtick, updatedSrc!)).toBe(
            "out: $sine('c4').scope({ trigger: `single`, triggerSource: 'R' })",
        );
    });
});
