import * as prettier from 'prettier';
import {
    applyEdit,
    extractControls,
    groupCollapseEdit,
    resolveControls,
} from '@shoreline/lang';
import {
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
} from '@shoreline/prettier-plugin';
import { describe, expect, test } from 'vitest';
import { CODE_STYLE as STYLE } from '../../edits/__tests__/codeStyle';

describe('extractControls', () => {
    test('reads sliders and buttons from literal calls, in source order', () => {
        const { sliders, buttons } = extractControls(`
            const vol = $slider('vol', 0.5, 0, 1);
            out: $sine('c4').amp(vol);
            $btn("hit");
            $toggleBtn('drone', true);
            $slider("off", -1, -2, 2);
        `);
        expect(sliders).toMatchObject([
            { label: 'vol', max: 1, min: 0, unit: 'number', value: 0.5 },
            { label: 'off', max: 2, min: -2, unit: 'number', value: -1 },
        ]);
        expect(buttons).toMatchObject([
            { label: 'hit', mode: 'gate', value: false },
            { label: 'drone', mode: 'toggle', value: true },
        ]);
    });

    test('records each call site: the callee and just inside the paren', () => {
        const source = `const g = $cGroup('G');\n$slider( 'x', 1, 0, 2, g);\n$btn('b');`;
        const { sliders, buttons, groups } = extractControls(source);
        expect(sliders[0].callStart).toBe(source.indexOf('$slider'));
        expect(sliders[0].argsStart).toBe(source.indexOf('$slider(') + 8);
        expect(buttons[0].callStart).toBe(source.indexOf('$btn'));
        expect(buttons[0].argsStart).toBe(source.indexOf('$btn(') + 5);
        expect(groups[0].callStart).toBe(source.indexOf('$cGroup'));
        expect(groups[0].argsStart).toBe(source.indexOf('$cGroup(') + 8);
    });

    test('converts hz and note sliders to V/Oct volts', () => {
        const { sliders } = extractControls(
            `$slider('root', 'c4', 'c2', 'c6'); $slider('f', '261.6255653005986hz', '55hz', '880hz');`,
        );
        expect(sliders[0]).toMatchObject({ unit: 'note', value: 0, min: -2 });
        expect(sliders[1]).toMatchObject({ unit: 'hz' });
        expect((sliders[1] as { value: number }).value).toBeCloseTo(0, 10);
    });

    test('finds controls nested inside other calls and functions', () => {
        const { sliders, buttons } = extractControls(
            `const voice = () => $saw($slider('p', 'a3', 'c2', 'c6')).amp($btn('gate'));`,
        );
        expect(sliders.map((s) => s.label)).toEqual(['p']);
        expect(buttons.map((b) => b.label)).toEqual(['gate']);
    });

    test('ignores controls in comments and strings', () => {
        const { sliders } = extractControls(`
            // $slider('a', 1, 0, 2)
            /* $slider('b', 1, 0, 2) */
            const s = "$slider('c', 1, 0, 2)";
        `);
        expect(sliders).toEqual([]);
    });

    test('reports labelled calls that evaluation would reject as incomplete', () => {
        const { sliders, buttons } = extractControls(`
            $slider('nonLiteral', x, 0, 1);
            $slider('arity', 1, 0);
            $slider('mixed', '440hz', 0, 5);
            $slider('backwards', 1, 2, 0);
            $slider('empty', 2, 2, 2);
            $slider('tooMany', 1, 0, 2, $cGroup('G'), 3);
            $slider('garbage', 'h4', 'c2', 'c6');
            $btn('extra', $cGroup('G'), 1);
            $toggleBtn('noState');
            $toggleBtn('numeric', 1);
        `);
        expect(sliders.every((s) => 'incomplete' in s)).toBe(true);
        expect(sliders.map((s) => s.label)).toEqual([
            'nonLiteral',
            'arity',
            'mixed',
            'backwards',
            'empty',
            'tooMany',
            'garbage',
        ]);
        expect(buttons.every((b) => 'incomplete' in b)).toBe(true);
        expect(buttons).toHaveLength(3);
    });

    test('omits calls without a literal label', () => {
        const { sliders } = extractControls(`$slider(name, 1, 0, 2);`);
        expect(sliders).toEqual([]);
    });

    test('keeps only the first control for a duplicated label', () => {
        const { sliders, buttons } = extractControls(`
            $slider('x', 1, 0, 2);
            $slider('x', 2, 0, 2);
            $btn('x');
        `);
        expect(sliders).toHaveLength(1);
        expect(sliders[0]).toMatchObject({ value: 1 });
        expect(buttons).toEqual([]);
    });

    test('tolerates incomplete code while typing', () => {
        const { sliders } = extractControls(`$slider('foo', 0, 0, 5)\n$sine(`);
        expect(sliders.map((s) => s.label)).toEqual(['foo']);
    });
});

describe('resolveControls', () => {
    test('a control mid-edit keeps its last valid state, marked incomplete', () => {
        const valid = resolveControls(
            extractControls(`$slider('cut', 1, 0, 5); $toggleBtn('t', true);`),
            undefined,
        );
        expect(valid.sliders[0].incomplete).toBe(false);

        // The user has deleted the min value and not yet typed a new one.
        const editing = resolveControls(
            extractControls(`$slider('cut', 1, , 5); $toggleBtn('t', );`),
            valid,
        );
        // The last valid values hold; the call site is the current one.
        expect(editing.sliders).toEqual([
            { ...valid.sliders[0], incomplete: true },
        ]);
        expect(editing.buttons).toEqual([
            {
                ...valid.buttons[0],
                argsStart: valid.buttons[0].argsStart - 1,
                callStart: valid.buttons[0].callStart - 1,
                incomplete: true,
            },
        ]);

        // Still mid-edit on the next keystroke: the last valid state holds.
        const stillEditing = resolveControls(
            extractControls(`$slider('cut', 1, -, 5)`),
            editing,
        );
        expect(stillEditing.sliders[0]).toMatchObject({
            incomplete: true,
            min: 0,
        });

        const done = resolveControls(
            extractControls(`$slider('cut', 1, -1, 5)`),
            stillEditing,
        );
        expect(done.sliders[0]).toMatchObject({ incomplete: false, min: -1 });
    });

    test('a new call with no valid state yet is not shown', () => {
        const resolved = resolveControls(
            extractControls(`$slider('foo', 0, `),
            undefined,
        );
        expect(resolved.sliders).toEqual([]);
    });

    test('keeps the source order with incomplete controls in their slot', () => {
        const valid = resolveControls(
            extractControls(`$slider('a', 1, 0, 2); $slider('b', 1, 0, 2);`),
            undefined,
        );
        const editing = resolveControls(
            extractControls(`$slider('a', 1, , 2); $slider('b', 1, 0, 2);`),
            valid,
        );
        expect(editing.sliders.map((s) => [s.label, s.incomplete])).toEqual([
            ['a', true],
            ['b', false],
        ]);
    });
});

describe('extractControls groups', () => {
    test('places controls in their groups, nested, in source order', () => {
        const { sliders, buttons, groups } = extractControls(`
            const synth = $cGroup('Synth');
            const amp = $cGroup('Amp', { collapsed: true, group: synth });
            $slider('top', 1, 0, 2);
            $slider('root', 'c3', 'c2', 'c5', synth);
            $slider('level', 0.5, 0, 1, amp);
            $btn('kick', $cGroup('Fx'));
        `);
        expect(groups.map((g) => [g.group, g.label, g.collapsed])).toEqual([
            [[], 'Synth', false],
            [['Synth'], 'Amp', true],
            [[], 'Fx', false],
        ]);
        expect(sliders.map((s) => [s.group, s.label])).toEqual([
            [[], 'top'],
            [['Synth'], 'root'],
            [['Synth', 'Amp'], 'level'],
        ]);
        expect(buttons.map((b) => [b.group, b.label])).toEqual([
            [['Fx'], 'kick'],
        ]);
    });

    test('a grouped control reads the same as an ungrouped one', () => {
        const { sliders, buttons } = extractControls(`
            const g = $cGroup('G');
            $slider('s', 2, 0, 5, g);
            $toggleBtn('t', true, g);
        `);
        expect(sliders[0]).toMatchObject({ group: ['G'], value: 2 });
        expect(buttons[0]).toMatchObject({
            group: ['G'],
            mode: 'toggle',
            value: true,
        });
    });

    test('labels repeat freely across groups but not within one', () => {
        const { sliders } = extractControls(`
            const a = $cGroup('A');
            const b = $cGroup('B');
            $slider('cut', 1, 0, 2, a);
            $slider('cut', 1, 0, 2, b);
            $slider('cut', 2, 0, 2, a);
        `);
        expect(sliders.map((s) => s.group)).toEqual([['A'], ['B']]);
    });

    test('a group whose collapsed state is not a literal cannot collapse', () => {
        const { groups } = extractControls(
            `$cGroup('G', { collapsed: 1 }); $cGroup('H', { collapsed: c });`,
        );
        expect(
            groups.map((g) => [g.label, g.collapsible, g.collapsed]),
        ).toEqual([
            ['G', false, false],
            ['H', false, false],
        ]);
    });

    test('a group without a collapsed literal can still collapse', () => {
        const { groups } = extractControls(
            `$cGroup('G'); $cGroup('H', {}); $cGroup('I', { group: $cGroup('J') });`,
        );
        expect(groups.every((g) => g.collapsible && !g.collapsed)).toBe(true);
    });

    test('keeps only the first of two groups with one path', () => {
        const { groups } = extractControls(
            `$cGroup('G', { collapsed: true }); $cGroup('G');`,
        );
        expect(groups.map((g) => [g.label, g.collapsed])).toEqual([
            ['G', true],
        ]);
    });

    test('omits controls whose group cannot be resolved', () => {
        const { sliders } = extractControls(
            `function voice(g) { $slider('x', 1, 0, 2, g); }`,
        );
        expect(sliders).toEqual([]);
    });
});

describe('.sl2 automatic binding cGroups', () => {
    test('creates automatic cGroups only for const/track bindings that define a control, leaving top-level void calls at root', () => {
        const source = [
            `$setTempo(120)`,
            `$setMainGain($slider('main', 5, 0, 5))`,
            `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
            `bass: $saw('c2')`,
            `kick: $tr808.kick(map._bd, { decay: $slider('decay', 3, 0, 5) }).amp($toggleBtn('on', true))`,
            `snare: $tr808.snare($btn('hit'))`,
        ].join('\n');
        const { buttons, groups, sliders } = extractControls(source, 'sl');
        expect(
            groups.map((g) => [g.group, g.label, g.collapsed, g.collapsible]),
        ).toEqual([
            [[], 'map', false, true],
            [[], 'kick', false, true],
            [[], 'snare', false, true],
        ]);
        expect(sliders.map((s) => [s.group, s.label])).toEqual([
            [[], 'main'],
            [['map'], 'chaos'],
            [['kick'], 'decay'],
        ]);
        expect(buttons.map((b) => [b.group, b.label])).toEqual([
            [['kick'], 'on'],
            [['snare'], 'hit'],
        ]);
    });

    test('nests track binding cGroups under their parent track group in any order', () => {
        const source = [
            `kick$drums: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
            `conga$perc: $tr808.highConga($\`x\`, { decay: $slider('decay', 1, 0, 5) })`,
            `empty$drums: $tr808.hiHat($\`x\`)`,
            `perc$drums: $group()`,
            `drums: $group()`,
            `unusedGroup: $group()`,
        ].join('\n');
        const { groups, sliders } = extractControls(source, 'sl');
        expect(groups.map((g) => [g.group, g.label])).toEqual([
            [['drums'], 'kick'],
            [['drums', 'perc'], 'conga'],
            [['drums'], 'perc'],
            [[], 'drums'],
        ]);
        expect(sliders.map((s) => [s.group, s.label])).toEqual([
            [['drums', 'kick'], 'decay'],
            [['drums', 'perc', 'conga'], 'decay'],
        ]);
    });

    test('handles track group cycles and undeclared parent groups safely', () => {
        const source = [
            `a$b: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
            `b$a: $group()`,
            `orphan$missing: $saw('c2').lpf($slider('cut', 2, 0, 5))`,
        ].join('\n');
        const { groups, sliders } = extractControls(source, 'sl');
        expect(sliders.map((s) => [s.group, s.label])).toEqual([
            [['a'], 'decay'],
            [['orphan'], 'cut'],
        ]);
        expect(groups.map((g) => [g.group, g.label])).toEqual([
            [[], 'a'],
            [[], 'orphan'],
        ]);
    });

    test('explicit $cGroup overrides automatic binding cGroup and suppresses unused auto group', () => {
        const source = [
            `const fx = $cGroup('fx', { collapsed: true })`,
            `drums: $group()`,
            `kick$drums: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, fx) })`,
        ].join('\n');
        const { groups, sliders } = extractControls(source, 'sl');
        expect(groups.map((g) => [g.group, g.label, g.collapsed])).toEqual([
            [[], 'fx', true],
        ]);
        expect(sliders.map((s) => [s.group, s.label])).toEqual([
            [['fx'], 'decay'],
        ]);
    });

    test('reads // @collapsed above const and track bindings and ignores detached or trailing comments', () => {
        const source = [
            `// @collapsed`,
            `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
            ``,
            `// Main drums bus`,
            `// @collapsed`,
            `drums: $group()`,
            ``,
            `// @collapsed`,
            `// Kick track`,
            `_kick$drums: $tr808.kick(map._bd, { decay: $slider('decay', 3, 0, 5) })`,
            ``,
            `// @collapsed`,
            ``,
            `bass: $saw('c2').lpf($slider('cut', 2, 0, 5)) // @collapsed`,
            `lead: $sine('c4').amp($slider('lvl', 1, 0, 5))`,
        ].join('\n');
        const { groups } = extractControls(source, 'sl');
        expect(groups.map((g) => [g.group, g.label, g.collapsed])).toEqual([
            [[], 'map', true],
            [[], 'drums', true],
            [['drums'], 'kick', true],
            [[], 'bass', false],
            [[], 'lead', false],
        ]);
    });

    test('groupCollapseEdit inserts and removes // @collapsed cleanly while preserving other comments', () => {
        const source = [
            `// Main kick`,
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        ].join('\n');
        const [kick] = extractControls(source, 'sl').groups;
        expect(kick.collapsed).toBe(false);

        const collapseEdit = groupCollapseEdit(
            source,
            kick.callStart,
            true,
            STYLE,
            'sl',
        );
        const collapsed = applyEdit(source, collapseEdit!);
        expect(collapsed).toBe(
            [
                `// Main kick`,
                `// @collapsed`,
                `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
            ].join('\n'),
        );

        const [collapsedKick] = extractControls(collapsed, 'sl').groups;
        expect(collapsedKick.collapsed).toBe(true);
        // No-op when already collapsed
        expect(
            groupCollapseEdit(
                collapsed,
                collapsedKick.callStart,
                true,
                STYLE,
                'sl',
            ),
        ).toBeNull();

        const expandEdit = groupCollapseEdit(
            collapsed,
            collapsedKick.callStart,
            false,
            STYLE,
            'sl',
        );
        expect(applyEdit(collapsed, expandEdit!)).toBe(source);
    });

    test('Prettier preserves // @collapsed above tracks and const bindings', async () => {
        const source = [
            `// @collapsed`,
            `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
            ``,
            `// @collapsed`,
            `drums: $group()`,
            ``,
            `// @collapsed`,
            `kick$drums: $tr808.kick(map._bd, { decay: $slider('decay', 3, 0, 5) })`,
        ].join('\n');
        const formatted = await prettier.format(source, {
            dialect: 'sl',
            parser: SHORELINE_PARSER,
            plugins: SHORELINE_PRETTIER_PLUGINS,
        });
        const { groups } = extractControls(formatted, 'sl');
        expect(groups.map((g) => [g.group, g.label, g.collapsed])).toEqual([
            [[], 'map', true],
            [[], 'drums', true],
            [['drums'], 'kick', true],
        ]);
    });

    test('creates automatic binding cGroups by default in .sl', () => {
        const { groups, sliders } = extractControls(
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        );
        expect(groups.map((g) => [g.group, g.label, g.auto])).toEqual([
            [[], 'kick', true],
        ]);
        expect(sliders.map((s) => [s.group, s.label])).toEqual([
            [['kick'], 'decay'],
        ]);
    });

    test('does not emit empty ghost auto cGroup for brand-new incomplete control, while retaining group for previously valid edit', () => {
        const brandNew = resolveControls(
            extractControls(
                `kick: $tr808.kick($\`x\`, { decay: $slider(`,
                'sl',
            ),
        );
        expect(brandNew.sliders).toEqual([]);
        expect(brandNew.groups).toEqual([]);

        const validSource = `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`;
        const prev = resolveControls(extractControls(validSource, 'sl'));
        const editing = resolveControls(
            extractControls(
                `kick: $tr808.kick($\`x\`, { decay: $slider('decay', , 0, 5) })`,
                'sl',
            ),
            prev,
        );
        expect(editing.sliders.map((s) => [s.group, s.label])).toEqual([
            [['kick'], 'decay'],
        ]);
        expect(editing.groups.map((g) => g.label)).toEqual(['kick']);
    });

    test('removes consecutive duplicate // @collapsed lines together on expand and handles indented same-line bindings', () => {
        const dupSource = [
            `// @collapsed`,
            `// @collapsed`,
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        ].join('\n');
        const [dupKick] = extractControls(dupSource, 'sl').groups;
        expect(dupKick.collapsed).toBe(true);
        const expandDup = groupCollapseEdit(
            dupSource,
            dupKick.callStart,
            false,
            STYLE,
            'sl',
        );
        expect(applyEdit(dupSource, expandDup!)).toBe(
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        );

        const sameLine = `  const a = 1; kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`;
        const [slKick] = extractControls(sameLine, 'sl').groups;
        const collapseSame = groupCollapseEdit(
            sameLine,
            slKick.callStart,
            true,
            STYLE,
            'sl',
        );
        const afterCollapse = applyEdit(sameLine, collapseSame!);
        expect(afterCollapse).toBe(
            `  const a = 1;\n  // @collapsed\n  kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        );
    });

    test('preserves automatic binding cGroup under loose recovery mid-edit for const bindings and block tracks', () => {
        const brokenConst = [
            `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
            `lead: $saw(`,
        ].join('\n');
        const resConst = extractControls(brokenConst, 'sl');
        expect(resConst.sliders.map((s) => [s.group, s.label])).toEqual([
            [['map'], 'chaos'],
        ]);

        const brokenBlock = [
            `kick: {`,
            `  const d = $slider('decay', 3, 0, 5)`,
            `  $tr808.kick($\`x\`, { decay: d }).`,
            `}`,
        ].join('\n');
        const resBlock = extractControls(brokenBlock, 'sl');
        expect(resBlock.sliders.map((s) => [s.group, s.label])).toEqual([
            [['kick'], 'decay'],
        ]);
    });

    test('resolves duplicate binding names to their own owning binding and parent group, and strips non-contiguous // @collapsed directives', () => {
        // Duplicate track names routed to different $groups keep their own group path
        const dupTracks = [
            `drumsA: $group()`,
            `drumsB: $group()`,
            `kick$drumsA: $tr808.kick($\`x\`, { decay: $slider('decayA', 3, 0, 5) })`,
            `kick$drumsB: $tr808.kick($\`x\`, { decay: $slider('decayB', 4, 0, 5) })`,
        ].join('\n');
        const dupRes = extractControls(dupTracks, 'sl');
        expect(dupRes.sliders.map((s) => [s.group, s.label])).toEqual([
            [['drumsA', 'kick'], 'decayA'],
            [['drumsB', 'kick'], 'decayB'],
        ]);

        // Duplicate `const kick` (no controls) + `kick:` (with control) attaches collapse state to `kick:`
        const shadowed = [
            `const kick = 1`,
            `// @collapsed`,
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        ].join('\n');
        const [kickGroup] = extractControls(shadowed, 'sl').groups;
        expect(kickGroup.label).toBe('kick');
        expect(kickGroup.callStart).toBe(shadowed.indexOf('kick:'));
        expect(kickGroup.collapsed).toBe(true);

        // Non-contiguous duplicate `// @collapsed` directives are all removed on expand while keeping intervening comments
        const nonContig = [
            `// @collapsed`,
            `// note about kick`,
            `// @collapsed`,
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
        ].join('\n');
        const [ncKick] = extractControls(nonContig, 'sl').groups;
        expect(ncKick.collapsed).toBe(true);
        const expandNc = groupCollapseEdit(
            nonContig,
            ncKick.callStart,
            false,
            STYLE,
            'sl',
        );
        const afterExpand = applyEdit(nonContig, expandNc!);
        expect(afterExpand).toBe(
            [
                `// note about kick`,
                `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`,
            ].join('\n'),
        );
        expect(extractControls(afterExpand, 'sl').groups[0].collapsed).toBe(
            false,
        );
    });
});
