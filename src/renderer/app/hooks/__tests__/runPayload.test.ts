// @vitest-environment jsdom

import { describe, expect, test, vi } from 'vitest';

vi.mock('../../../keybindings/dispatch', () => ({
    getActiveEditor: () => null,
}));

import type { DSLExecuteResult } from '../../../../shared/ipcTypes';
import type { EqPanelController } from '../../../eq/eqPanelController';
import type { KeyframesPanelController } from '../../../keyframes/keyframesPanelController';
import { runPayload } from '../runPayload';

const noPanels = () => ({
    decorations: null,
    defs: [],
    model: null,
    moduleIdRemap: {},
    params: new Map(),
});
const stage = vi.fn(noPanels);
const panels = {
    eqController: { stage } as unknown as EqPanelController,
    keyframesController: { stage } as unknown as KeyframesPanelController,
};

const SLIDER = {
    label: 'cutoff',
    max: 5,
    min: 0,
    moduleId: 'slider-1',
    value: 2,
};
const TRACK = { key: 'bass', moduleId: 'tap-bass' };
/** A run that played one slider and one track, with a slot held back. */
const PLAYED = {
    appliedPatch: { modules: [], scopes: [], vuMeters: [TRACK] },
    mixerGates: { bass: true },
    partial: true,
    sliders: [SLIDER],
    slotDiff: { updatedSlots: ['track:bass'] },
    slotErrors: [{ message: 'bad gain', name: 'lead', slotId: 'track:lead' }],
    success: true,
} as unknown as DSLExecuteResult;

const BUFFER = {
    bufferId: '/ws/song.sl',
    code: 'bass: $saw(1)',
    sourceId: 'song',
};

describe('a buffer run', () => {
    test("shows its controls and tracks, and records the buffer's slots", () => {
        const payload = runPayload(PLAYED, BUFFER, panels, 3);
        expect(payload.clickMark).toBe(3);
        expect(payload.ui).toMatchObject({
            bufferId: '/ws/song.sl',
            mixerGates: { bass: true },
            sliderDefs: [SLIDER],
            sourceId: 'song',
            vuOutputs: [TRACK],
        });
        expect(payload.slotRun).toMatchObject({
            bufferId: '/ws/song.sl',
            committedSource: 'bass: $saw(1)',
            source: 'bass: $saw(1)',
        });
        expect(payload.failure).toContain('lead: bad gain');
    });

    test('records the editor text it ran from', () => {
        const payload = runPayload(
            PLAYED,
            { ...BUFFER, editorSource: 'bass: $saw(1) // live' },
            panels,
            0,
        );
        expect(payload.slotRun?.source).toBe('bass: $saw(1) // live');
    });
});

describe('an audition', () => {
    const audition = { label: 'intro', nodeId: 'u1' };

    test('shows nothing of its own and records no slots', () => {
        stage.mockClear();
        const payload = runPayload(PLAYED, { ...BUFFER, audition }, panels, 3);
        expect(payload.slotRun).toBeNull();
        expect(payload.ui).toMatchObject({
            bufferId: '/ws/song.sl',
            buttonDefs: [],
            controlAnchors: null,
            mixerGates: {},
            scopeViews: [],
            sliderDefs: [],
            sourceId: 'song',
            vuOutputs: [],
        });
        expect(payload.ui.eqPanels.defs).toEqual([]);
        expect(payload.ui.keyframesPanels.defs).toEqual([]);
        expect(stage).not.toHaveBeenCalled();
    });

    test('plays its node, and shows no buffer slot failure', () => {
        const payload = runPayload(PLAYED, { ...BUFFER, audition }, panels, 0);
        expect(payload.play).toEqual(audition);
        expect(payload.failure).toBeNull();
        expect(runPayload(PLAYED, BUFFER, panels, 0).play).toBe('buffer');
    });
});
