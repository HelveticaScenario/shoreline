import { describe, expect, test } from 'vitest';

import type { ButtonDefinition } from '../../../shared/dsl/buttonTypes';
import type { SliderDefinition } from '../../../shared/dsl/sliderTypes';
import { track } from '../../mixer/__tests__/mixerHarness';
import { syncControls, syncedModuleIds, syncOutput } from '../engineSync';

const slider = (moduleId: string, value: number) =>
    ({ label: moduleId, max: 5, min: 0, moduleId, value }) as SliderDefinition;
const button = (
    moduleId: string,
    value: boolean,
    mode: ButtonDefinition['mode'] = 'toggle',
): ButtonDefinition => ({ group: [], label: moduleId, mode, moduleId, value });

/** A track with one send, to bus `bus` at `value`. */
const sending = (bus: string, value: number) =>
    track('lead', {
        sends: [{ bus, locked: false, moduleId: `send-${bus}`, value }],
    });

describe('syncedModuleIds', () => {
    test('names sliders, toggle buttons and every mixer dial but mutes', () => {
        const ui = {
            buttonDefs: [button('tog', false), button('gate', false, 'gate')],
            sliderDefs: [slider('s', 1)],
            vuOutputs: [sending('fx', 0)],
        };
        expect(syncedModuleIds(ui)).toEqual([
            's',
            'tog',
            'gain-lead',
            'pan-lead',
            'send-fx',
        ]);
    });
});

describe('syncControls', () => {
    const ui = {
        buttonDefs: [button('tog', false), button('gate', false, 'gate')],
        sliderDefs: [slider('s', 1)],
    };

    test('shows the engine values of controls still at the run values', () => {
        const synced = syncControls(ui, ui, {
            gate: { value: 5 },
            s: { value: 3 },
            tog: { value: 5 },
        });
        expect(synced.sliderDefs[0].value).toBe(3);
        expect(synced.buttonDefs.map((b) => b.value)).toEqual([true, false]);
    });

    test('keeps a control the user moved after the run was shown', () => {
        const shown = {
            buttonDefs: [button('tog', true), ui.buttonDefs[1]],
            sliderDefs: [slider('s', 2)],
        };
        const synced = syncControls(shown, ui, {
            s: { value: 3 },
            tog: { value: 0 },
        });
        expect(synced).toBe(shown);
    });

    test('returns the shown controls themselves when the engine agrees', () => {
        expect(
            syncControls(ui, ui, { s: { value: 1 }, tog: { value: 0 } }),
        ).toBe(ui);
    });
});

describe('syncOutput', () => {
    const initial = sending('fx', 0);

    test('shows the engine values of gain, pan and sends', () => {
        const synced = syncOutput(initial, initial, {
            'gain-lead': { value: 3 },
            'pan-lead': { value: -2 },
            'send-fx': { value: 4 },
        });
        expect(synced.gain.value).toBe(3);
        expect(synced.pan?.value).toBe(-2);
        expect(synced.sends?.[0].value).toBe(4);
    });

    test('keeps a dial the user moved after the run was shown', () => {
        const moved = { ...initial, gain: { ...initial.gain, value: 4 } };
        const synced = syncOutput(moved, initial, {
            'gain-lead': { value: 3 },
            'pan-lead': { value: -2 },
        });
        expect(synced.gain.value).toBe(4);
        expect(synced.pan?.value).toBe(-2);
    });

    test('keeps a send whose bus is not the one the run had there', () => {
        const other = sending('verb', 1);
        const synced = syncOutput(other, initial, {
            'send-fx': { value: 4 },
            'send-verb': { value: 4 },
        });
        expect(synced).toBe(other);
    });

    test('leaves mute alone whatever the gate holds', () => {
        const synced = syncOutput(initial, initial, {
            'mute-lead': { value: 0 },
        });
        expect(synced).toBe(initial);
    });
});
