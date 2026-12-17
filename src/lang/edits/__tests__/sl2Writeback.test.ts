import { describe, expect, test } from 'vitest';
import {
    applyEdit,
    computeEqLaneEdit,
    computeEqSourceEdit,
    computeKeyframesSourceEdit,
    computeSetMainGainEdit,
    computeTrackOptionEdit,
    computeTrackSendEdit,
    computeTrackStateEdit,
    editScopeConfig,
    eqLiteralSpans,
    extractControls,
    groupCollapseEdit,
    keyframeLiteralSpans,
    parseShoreline,
    type SourceEdit,
} from '@shoreline/lang';
import { CODE_STYLE } from './codeStyle';

function apply(source: string, edit: SourceEdit | null): string | null {
    return edit ? applyEdit(source, edit) : null;
}

describe('.sl2 source writeback', () => {
    describe('EQ panel edits', () => {
        const source = [
            `const wav = '/wavs/alan.wav'`,
            `alan: {`,
            `    const g = $cGroup('alan', { collapsed: false })`,
            `    $sampler(wav, $toggleBtn('play', false, g)).eq({`,
            `        ui: true,`,
            `        sections: [{ type: 'peak', freq: '1354hz', gain: 13.5, q: 0.37 }],`,
            `    })`,
            `}.track({ gain: 5 })`,
        ].join('\n');
        const anchor = source.indexOf('.eq(') + 1;
        const target = { count: 1, list: null, listCount: 1 };

        test('locates literal spans inside a block track referencing const bindings', () => {
            const spans = eqLiteralSpans(
                source,
                anchor,
                [
                    { field: 'freq', index: 0, key: 'freq', target },
                    { field: 'gain', index: 0, key: 'gain', target },
                    { field: 'q', index: 0, key: 'q', target },
                ],
                'sl2',
            );
            expect(spans.size).toBe(3);
            expect(
                source.slice(spans.get('freq')!.start, spans.get('freq')!.end),
            ).toBe("'1354hz'");
            expect(
                source.slice(spans.get('gain')!.start, spans.get('gain')!.end),
            ).toBe('13.5');
        });

        test('adds and removes EQ sections and splits lanes', () => {
            const added = computeEqSourceEdit(
                source,
                anchor,
                target,
                {
                    fields: {
                        freq: (q) => `${q}200hz${q}`,
                        gain: () => '3',
                        type: (q) => `${q}peak${q}`,
                    },
                    kind: 'add',
                },
                CODE_STYLE,
                'sl2',
            );
            expect(added.ok).toBe(true);
            if (!added.ok) {
                return;
            }
            const afterAdd = apply(source, added.edit)!;
            expect(afterAdd).toContain(
                `{ type: 'peak', freq: '200hz', gain: 3 }`,
            );
            expect(
                parseShoreline(afterAdd, { cache: false, dialect: 'sl2' })
                    .recovered,
            ).toBe(false);

            const split = computeEqLaneEdit(
                source,
                anchor,
                0,
                { kind: 'split' },
                CODE_STYLE,
                'sl2',
            );
            expect(split.ok).toBe(true);
            if (!split.ok) {
                return;
            }
            const afterSplit = apply(source, split.edit)!;
            expect(
                parseShoreline(afterSplit, { cache: false, dialect: 'sl2' })
                    .recovered,
            ).toBe(false);
        });
    });

    describe('Keyframes panel edits', () => {
        const source = [
            `const env = $keyframes([0, [5, 0.5], 0], { ui: true })`,
            `lead: $saw('c3').amp(env)`,
        ].join('\n');
        const anchor = source.indexOf('$keyframes');

        test('locates literal spans and edits keyframes in a const binding', () => {
            const spans = keyframeLiteralSpans(
                source,
                anchor,
                3,
                [
                    {
                        key: 'v1',
                        op: { index: 1, kind: 'value', lane: 0 },
                        part: 0,
                        parts: 1,
                    },
                    {
                        key: 'p1',
                        op: { index: 1, kind: 'position', position: '0.5' },
                        part: 0,
                        parts: 1,
                    },
                ],
                'sl2',
            );
            expect(
                source.slice(spans.get('v1')!.start, spans.get('v1')!.end),
            ).toBe('5');
            expect(
                source.slice(spans.get('p1')!.start, spans.get('p1')!.end),
            ).toBe('0.5');

            const added = computeKeyframesSourceEdit(
                source,
                anchor,
                3,
                { index: 2, kind: 'add', position: '0.75', value: '2.5' },
                CODE_STYLE,
                'sl2',
            );
            expect(added.ok).toBe(true);
            if (!added.ok) {
                return;
            }
            const afterAdd = apply(source, added.edit)!;
            expect(afterAdd).toBe(
                [
                    `const env = $keyframes([0, [5, 0.5], [2.5, 0.75], 0], { ui: true })`,
                    `lead: $saw('c3').amp(env)`,
                ].join('\n'),
            );

            const wrapped = computeKeyframesSourceEdit(
                source,
                anchor,
                3,
                { kind: 'wrap', wrap: false },
                CODE_STYLE,
                'sl2',
            );
            expect(wrapped.ok).toBe(true);
            if (!wrapped.ok) {
                return;
            }
            expect(apply(source, wrapped.edit)).toContain(`wrap: false`);
        });
    });

    describe('Scope inline edits', () => {
        test('edits .scope() inside a block track with const references', () => {
            const source = [
                `const src = $saw('c3')`,
                `lead: {`,
                `    const g = $cGroup('lead')`,
                `    src.lpf($slider('cut', '1000hz', '100hz', '8000hz', g)).scope()`,
                `}`,
            ].join('\n');
            const anchor = source.indexOf('.scope(') + 1;
            const edit = editScopeConfig(
                source,
                anchor,
                {
                    height: 120,
                    range: [-10, 10],
                    timebase: 'bar',
                    trigger: true,
                },
                CODE_STYLE,
                'sl2',
            );
            const result = apply(source, edit)!;
            expect(result).toContain(`height: 120`);
            expect(result).toContain(`timebase: 'bar'`);
            expect(result).toContain(`range: [-10, 10]`);
            expect(result).toContain(`trigger: true`);
            expect(
                parseShoreline(result, { cache: false, dialect: 'sl2' })
                    .recovered,
            ).toBe(false);
        });
    });

    describe('Mixer edits on .sl2 tracks', () => {
        test('chains .track() directly onto a block-expression track without extra parens', () => {
            const source = [
                `const drumG = $cGroup('drums')`,
                `kick: {`,
                `    const g = $cGroup('kick', { group: drumG })`,
                `    $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, g) })`,
                `}`,
            ].join('\n');
            const anchor = source.indexOf('kick:');
            const edit = computeTrackOptionEdit(
                source,
                anchor,
                'kick',
                'gain',
                4.25,
                false,
                CODE_STYLE,
                'sl2',
            );
            const result = apply(source, edit)!;
            expect(result).toBe(`${source}.track({ gain: 4.25 })`);
            expect(
                parseShoreline(result, { cache: false, dialect: 'sl2' })
                    .recovered,
            ).toBe(false);
        });

        test('edits and removes options on }.track({ ... }), mute/solo, sends, and top-level main gain', () => {
            const source = [
                `verb: $bus((m) => m.reverb(5))`,
                `const lvl = 2`,
                `kick: {`,
                `    const g = $cGroup('kick')`,
                `    $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, g) })`,
                `}.track({ gain: 4 })`,
            ].join('\n');
            const anchor = source.indexOf('kick:');

            const gainEdited = apply(
                source,
                computeTrackOptionEdit(
                    source,
                    anchor,
                    'kick',
                    'gain',
                    3.5,
                    false,
                    CODE_STYLE,
                    'sl2',
                ),
            )!;
            expect(gainEdited).toContain(`}.track({ gain: 3.5 })`);

            const muted = apply(
                source,
                computeTrackStateEdit(
                    source,
                    anchor,
                    'kick',
                    { mute: true, solo: false },
                    'sl2',
                ),
            )!;
            expect(muted).toContain(`_kick: {`);

            const sent = apply(
                source,
                computeTrackSendEdit(
                    source,
                    anchor,
                    'kick',
                    'verb',
                    2.5,
                    false,
                    new Set(['verb']),
                    CODE_STYLE,
                    'sl2',
                ),
            )!;
            expect(sent).toContain(`}.track({ gain: 4, sends: [verb, 2.5] })`);

            // A const send level is unsettled, not a literal.
            const unsettledSource = source.replace(
                '.track({ gain: 4 })',
                '.track({ sends: [verb, lvl] })',
            );
            expect(
                computeTrackSendEdit(
                    unsettledSource,
                    unsettledSource.indexOf('kick:'),
                    'kick',
                    'verb',
                    3,
                    false,
                    new Set(['verb']),
                    CODE_STYLE,
                    'sl2',
                ),
            ).toBeNull();

            const withMainGain = apply(
                source,
                computeSetMainGainEdit(source, 4.5, 'sl2'),
            )!;
            expect(withMainGain).toContain(`\n$setMainGain(4.5)\n`);
            const editedMainGain = apply(
                withMainGain,
                computeSetMainGainEdit(withMainGain, 3.25, 'sl2'),
            )!;
            expect(editedMainGain).toContain(`\n$setMainGain(3.25)\n`);
        });

        test('edits .track({ ... }) when returned as the tail expression of a BlockExpression', () => {
            const source = [
                `verb: $bus((m) => m.reverb(5))`,
                `kick: {`,
                `    const s = $saw('c2')`,
                `    s.track({ gain: 4 })`,
                `}`,
            ].join('\n');
            const anchor = source.indexOf('kick:');
            const gainEdited = apply(
                source,
                computeTrackOptionEdit(
                    source,
                    anchor,
                    'kick',
                    'gain',
                    3.25,
                    false,
                    CODE_STYLE,
                    'sl2',
                ),
            )!;
            expect(gainEdited).toContain(`s.track({ gain: 3.25 })`);

            const sent = apply(
                source,
                computeTrackSendEdit(
                    source,
                    anchor,
                    'kick',
                    'verb',
                    2,
                    false,
                    new Set(['verb']),
                    CODE_STYLE,
                    'sl2',
                ),
            )!;
            expect(sent).toContain(`s.track({ gain: 4, sends: [verb, 2] })`);
            expect(
                parseShoreline(sent, { cache: false, dialect: 'sl2' })
                    .recovered,
            ).toBe(false);
        });
    });

    describe('Control extraction and group collapse in .sl2', () => {
        test('resolves nested const cGroup + block-local cGroup and toggles collapse', () => {
            const source = [
                `const drumG = $cGroup('drums', { collapsed: true })`,
                `kick: {`,
                `    const g = $cGroup('kick', { group: drumG })`,
                `    $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, g) })`,
                `}`,
            ].join('\n');
            const extracted = extractControls(source, 'sl2');
            expect(extracted.groups.map((g) => [...g.group, g.label])).toEqual([
                ['drums'],
                ['drums', 'kick'],
            ]);
            expect(extracted.sliders).toHaveLength(1);
            expect(extracted.sliders[0].group).toEqual(['drums', 'kick']);

            const kickGroup = extracted.groups[1];
            const edit = groupCollapseEdit(
                source,
                kickGroup.callStart,
                true,
                CODE_STYLE,
                'sl2',
            );
            const result = apply(source, edit)!;
            expect(result).toContain(
                `$cGroup('kick', { group: drumG, collapsed: true })`,
            );
        });
    });
});
