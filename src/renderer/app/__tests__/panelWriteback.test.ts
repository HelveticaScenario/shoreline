import type { editor } from 'monaco-editor';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { realTextModel } from './realTextModel';
import { stubFrames } from './stubFrames';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';
import {
    extractControls,
    isTrackStatement,
    parseShoreline,
    resolveControls,
    type TrackStatement,
} from '@shoreline/lang';
import { applyButtonChange, applyGroupCollapse } from '../buttonChange';
import { EditGesture } from '../editGesture';
import { followControls } from '../followControls';
import { createModelAnchors, createModelRanges } from '../modelAnchors';
import { applySliderChange } from '../sliderChange';
import { rangeOfSpan } from '../../components/monaco/positions';
import { createScopeConfigWriter } from '../../components/monaco/scopeZoneSourceEdits';
import { addSection, changeSection } from '../../eq/eqPanelOps';
import {
    emptyEqPanel,
    type EqPanelContext,
    type PanelCallbacks,
    type PanelRuntime,
} from '../../eq/eqPanelRuntime';
import { contextOver } from '../../inlinePanel/__tests__/panelHarness';
import { addKeyframe, moveKeyframe } from '../../keyframes/keyframesPanelOps';
import {
    emptyKeyframesPanel,
    type KeyframesPanel,
    type KeyframesPanelCallbacks,
    type KeyframesPanelContext,
} from '../../keyframes/keyframesPanelRuntime';
import { MixerController } from '../../mixer/MixerController';
import { SOURCE_ID, track } from '../../mixer/__tests__/mixerHarness';

const PATCH_URI = 'file:///workspace/song.sl.mts';
const noopParam = vi.fn(() => Promise.resolve());

describe('panel writeback through a text model', () => {
    beforeEach(() => {
        stubFrames();
    });

    test('sliders, toggle buttons, and group collapse write back on a model', () => {
        const source = [
            `const drumG = $cGroup('drums', { collapsed: false })`,
            `const g = $cGroup('kick', { group: drumG })`,
            `const on = $toggleBtn('active', true, g)`,
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, g) }).amp(on)`,
        ].join('\n');
        const { model, text } = realTextModel(source, PATCH_URI);
        const { buttons, groups, sliders } = resolveControls(
            extractControls(source),
        );

        const sliderGesture = new EditGesture(model);
        applySliderChange(
            sliders[0],
            sliders,
            1.75,
            'kick/$slider-1',
            sliderGesture,
            noopParam,
        );
        sliderGesture.end();
        expect(text()).toContain(`$slider('decay', 1.75, 0, 5, g)`);

        const btnGesture = new EditGesture(model);
        applyButtonChange(
            buttons[0],
            buttons,
            false,
            'kick/$toggleBtn-1',
            btnGesture,
            noopParam,
        );
        btnGesture.end();
        expect(text()).toContain(`$toggleBtn('active', false, g)`);

        const groupGesture = new EditGesture(model);
        applyGroupCollapse(groups[0], groups, true, groupGesture, CODE_STYLE);
        groupGesture.end();
        expect(text()).toContain(
            `const drumG = $cGroup('drums', { collapsed: true })`,
        );
    });

    test('automatic binding cGroups collapse and expand via // @collapsed comments and write back controls', () => {
        const source = [
            `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
            ``,
            `drums: $group()`,
            ``,
            `kick$drums: $tr808.kick(map._bd, {`,
            `    decay: $slider('decay', 3, 0, 5),`,
            `}).amp($toggleBtn('on', true))`,
        ].join('\n');
        const { model, text } = realTextModel(source, PATCH_URI);

        const initial = resolveControls(extractControls(text()));
        expect(
            initial.groups.map((g) => [g.group, g.label, g.collapsed]),
        ).toEqual([
            [[], 'map', false],
            [[], 'drums', false],
            [['drums'], 'kick', false],
        ]);
        expect(initial.sliders.map((s) => [s.group, s.label])).toEqual([
            [['map'], 'chaos'],
            [['drums', 'kick'], 'decay'],
        ]);

        // Collapse map, drums, and kick
        for (const label of ['map', 'drums', 'kick']) {
            const current = resolveControls(extractControls(text()));
            const g = current.groups.find((one) => one.label === label)!;
            const gesture = new EditGesture(model);
            applyGroupCollapse(g, current.groups, true, gesture, CODE_STYLE);
            gesture.end();
        }
        expect(text()).toBe(
            [
                `// @collapsed`,
                `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
                ``,
                `// @collapsed`,
                `drums: $group()`,
                ``,
                `// @collapsed`,
                `kick$drums: $tr808.kick(map._bd, {`,
                `    decay: $slider('decay', 3, 0, 5),`,
                `}).amp($toggleBtn('on', true))`,
            ].join('\n'),
        );

        // Slider writeback works inside a collapsed auto-grouped binding
        const afterCollapse = resolveControls(extractControls(text()));
        expect(afterCollapse.groups.every((g) => g.collapsed)).toBe(true);
        const decay = afterCollapse.sliders.find((s) => s.label === 'decay')!;
        const sliderGesture = new EditGesture(model);
        applySliderChange(
            decay,
            afterCollapse.sliders,
            1.25,
            '__slider_drums/kick/decay',
            sliderGesture,
            noopParam,
        );
        sliderGesture.end();
        expect(text()).toContain(`decay: $slider('decay', 1.25, 0, 5)`);

        // Expand drums removes only drums's // @collapsed comment
        const beforeExpand = resolveControls(extractControls(text()));
        const drumsGroup = beforeExpand.groups.find(
            (g) => g.label === 'drums',
        )!;
        const expandGesture = new EditGesture(model);
        applyGroupCollapse(
            drumsGroup,
            beforeExpand.groups,
            false,
            expandGesture,
            CODE_STYLE,
        );
        expandGesture.end();
        expect(text()).toBe(
            [
                `// @collapsed`,
                `const map = $drumMap({ chaos: $slider('chaos', 2, 0, 5) })`,
                ``,
                `drums: $group()`,
                ``,
                `// @collapsed`,
                `kick$drums: $tr808.kick(map._bd, {`,
                `    decay: $slider('decay', 1.25, 0, 5),`,
                `}).amp($toggleBtn('on', true))`,
            ].join('\n'),
        );
    });

    test('mixer gain, pan, sends, mute, and main gain write back on a track', () => {
        const source = [
            `verb: $bus((m) => m.reverb(5))`,
            `const g = $cGroup('kick')`,
            `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5, g) })`,
        ].join('\n');
        const { model, text } = realTextModel(source, PATCH_URI);
        const parsed = parseShoreline(source);
        const outputs = [
            track('verb', { isBus: true }),
            track('kick', {
                sends: [
                    { bus: 'verb', locked: false, moduleId: 's-1', value: 0 },
                ],
            }),
            track('__main__', { main: true, sourceLocation: undefined }),
        ];
        const anchors = createModelAnchors(
            model,
            outputs.map(({ key }) => {
                const stmt = parsed.program.body.find(
                    (st): st is TrackStatement =>
                        isTrackStatement(st) && st.name.value === key,
                );
                if (!stmt) {
                    return null;
                }
                const { column, lineNumber } = model.getPositionAt(
                    stmt.label.start,
                );
                return { column, line: lineNumber };
            }),
        );
        const mixer = new MixerController({
            setMixerMuteSolo: () => Promise.resolve({}),
            setModuleParam: noopParam,
            setVideoStrip: () => Promise.resolve(),
        });
        mixer.edits.attachEditor({
            getModel: () => model,
            getSelections: () => null,
        } as unknown as editor.IStandaloneCodeEditor);
        mixer.edits.setCodeStyle(CODE_STYLE);
        mixer.edits.setVisibleBuffer(SOURCE_ID);
        mixer.commit({
            anchors,
            bufferPath: SOURCE_ID,
            outputs,
            sourceId: SOURCE_ID,
            videoStrips: [],
        });

        mixer.gain.change('kick', -6, false);
        mixer.gain.commit('kick', false);
        expect(text()).toContain(`.track({ gain: 4.5 })`);

        mixer.knobs.commit('kick', 'send:verb', 2, false);
        expect(text()).toContain(
            `.track({\n    gain: 4.5,\n    sends: [verb, 2],\n})`,
        );

        mixer.tracks.toggle('kick', 'mute', false);
        expect(text()).toContain(`_kick: $tr808`);

        mixer.gain.change('__main__', -12, false);
        mixer.gain.commit('__main__', false);
        expect(text()).toContain(`\n$setMainGain(4)\n`);
    });

    test('EQ panel writes section edits and additions back on a model', () => {
        const source = [
            `const sig = $saw('c3')`,
            `lead: sig.eq({ ui: true, sections: [{ type: 'peak', freq: '1000hz', gain: 0, q: 1 }] })`,
        ].join('\n');
        const { model, text } = realTextModel(source, PATCH_URI);
        const call = `eq({ ui: true, sections: [{ type: 'peak', freq: '1000hz', gain: 0, q: 1 }] })`;
        const start = source.indexOf(call);
        const decorations = createModelRanges(model, [
            rangeOfSpan(model, { end: start + call.length, start }),
        ]);
        const { ctx } = contextOver<PanelRuntime>({ decorations, model });
        const panel = emptyEqPanel(
            {
                key: 'eq:lead/$eq-1',
                moduleId: 'lead/$eq-1',
                sourceLocation: { column: 11, line: 2, offset: start },
                spectrum: {
                    lanes: [0],
                    moduleId: 'lead/$eq-1',
                    msPerFrame: 10,
                    portName: 'output',
                },
            },
            {} as PanelCallbacks,
        );
        panel.params.sections = [{ freq: 1000, gain: 0, q: 1, type: 'peak' }];
        panel.engineParams = structuredClone(panel.params);

        changeSection(
            ctx as EqPanelContext,
            panel,
            0,
            { gainDb: 6 },
            'commit',
            false,
        );
        expect(text()).toContain(`gain: 6`);

        addSection(ctx as EqPanelContext, panel, 250, -3);
        expect(text()).toContain(`{ type: 'peak', freq: '250hz', gain: -3 }`);
    });

    test('Keyframes panel writes drags and additions back on a model', () => {
        const source = [
            `const env = $keyframes([0, [5, 0.5], 0], { ui: true })`,
            `lead: $saw('c3').amp(env)`,
        ].join('\n');
        const { model, text } = realTextModel(source, PATCH_URI);
        const call = `$keyframes([0, [5, 0.5], 0], { ui: true })`;
        const start = source.indexOf(call);
        const decorations = createModelRanges(model, [
            rangeOfSpan(model, { end: start + call.length, start }),
        ]);
        const { ctx } = contextOver<KeyframesPanel>({ decorations, model });
        const panel = emptyKeyframesPanel(
            {
                key: 'kf:env/$keyframes-1',
                moduleId: 'env/$keyframes-1',
                sourceLocation: { column: 13, line: 1, offset: start },
            },
            {} as KeyframesPanelCallbacks,
        );
        panel.params.keyframes = [0, [5, 0.5], 0];
        panel.engineParams = structuredClone(panel.params);

        moveKeyframe(
            ctx as KeyframesPanelContext,
            panel,
            1,
            { value: 2.5 },
            'commit',
        );
        expect(text()).toContain(`[0, [2.5, 0.5], 0]`);

        addKeyframe(ctx as KeyframesPanelContext, panel, 0.75, 4);
        expect(text()).toContain(`[0, [2.5, 0.5], [4, 0.75], 0]`);
    });

    test('Scope inline controls write config changes back on a model', () => {
        const source = [`const sig = $saw('c3')`, `lead: sig.scope()`].join(
            '\n',
        );
        const { model, text } = realTextModel(source, PATCH_URI);
        const call = `scope()`;
        const start = source.indexOf(call);
        const ranges = createModelRanges(model, [
            rangeOfSpan(model, { end: start + call.length, start }),
        ]);
        const write = createScopeConfigWriter(
            {
                getModel: () => model,
                getSelections: () => [],
            } as unknown as editor.IStandaloneCodeEditor,
            (index) => ranges.getRange(index),
            () => CODE_STYLE,
        );

        write(0, { range: [-10, 10], timebase: 'beat', trigger: true });
        expect(text()).toContain(
            `sig.scope({ timebase: 'beat', range: [-10, 10], trigger: true })`,
        );
    });

    test('followControls immediately invalidates on // @collapsed edits so group toggles have no 50ms lag', () => {
        const before = `kick: $tr808.kick($\`x\`, { decay: $slider('decay', 3, 0, 5) })`;
        const after = `// @collapsed\n${before}`;
        const resolved = resolveControls(extractControls(before));
        expect(followControls(resolved, before, after)).toBeNull();

        const resolvedCollapsed = resolveControls(extractControls(after));
        expect(followControls(resolvedCollapsed, after, before)).toBeNull();
    });
});
