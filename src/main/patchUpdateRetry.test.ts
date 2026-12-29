import { stripState } from '../shared/video/__tests__/stripState';
import type { PatchGraph, PatchMixerSpec } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import {
    isQueued,
    prepareRetry,
    stampToSend,
    waitsForBar,
} from './patchUpdateRetry';

const patchOf = (): PatchGraph => ({
    modules: [
        { id: 'osc', moduleType: '$sine', params: { freq: 1 } },
        { id: 'knob', moduleType: '$signal', params: { value: 0.2 } },
    ],
    scopes: [],
    vuMeters: [],
});

const mixerOf = (mute: boolean): PatchMixerSpec => ({
    strips: [
        {
            key: 'bass',
            kind: 'track',
            mute,
            muteModuleId: '__vuMute_bass',
            solo: false,
        },
    ],
    video: {
        mainOpacity: mute ? 0.5 : 1,
        strips: [
            {
                blend: mute ? 'add' : 'normal',
                isGroup: false,
                key: 'back',
                levels: stripState('back').levels,
                mute,
                picture: 0,
                solo: false,
            },
        ],
    },
});

const engineWith = (
    params: Record<string, unknown>,
    nextStamp: number,
    mixer: PatchMixerSpec | null = null,
) => ({
    beginPatchUpdate: vi.fn(() => nextStamp),
    getModuleParams: vi.fn((ids: string[]) =>
        Object.fromEntries(
            ids.filter((id) => id in params).map((id) => [id, params[id]]),
        ),
    ),
    mixerSpec: vi.fn(() => mixer),
});

describe('isQueued', () => {
    it('is true only for updates that wait for a bar or a beat', () => {
        expect(isQueued('NextBar')).toBe(true);
        expect(isQueued('NextBeat')).toBe(true);
        expect(isQueued('Immediate')).toBe(false);
        expect(isQueued(undefined)).toBe(false);
    });
});

describe('waitsForBar', () => {
    it.each([
        ['NextBar', false, false, true],
        ['NextBeat', false, false, true],
        ['Immediate', false, true, false],
        ['Immediate', true, true, true],
        ['Immediate', true, false, false],
        [undefined, true, false, false],
    ] as const)(
        'for trigger %s, buffer switch %s and Link %s is %s',
        (trigger, resetClock, linkEnabled, expected) => {
            expect(waitsForBar(trigger, resetClock, linkEnabled)).toBe(
                expected,
            );
        },
    );
});

describe('prepareRetry', () => {
    it('retries an immediate update from the engine params with a fresh stamp', () => {
        const patch = patchOf();
        const engine = engineWith({ knob: { value: 0.9 } }, 7);
        expect(prepareRetry(engine, patch, 5, false, 3)).toBe(7);
        expect(engine.getModuleParams).toHaveBeenCalledWith(['osc', 'knob']);
        expect(patch.modules.map((m) => m.params)).toEqual([
            { freq: 1 },
            { value: 0.9 },
        ]);
    });

    it('keeps tempoSet on the clock module when copying params from the engine', () => {
        const patch: PatchGraph = {
            modules: [
                {
                    id: 'ROOT_CLOCK',
                    moduleType: '$clock',
                    params: { tempo: 140, tempoSet: true },
                },
            ],
            scopes: [],
            vuMeters: [],
        };
        const engine = engineWith({ ROOT_CLOCK: { tempo: 140 } }, 9);
        expect(prepareRetry(engine, patch, 5, false, 3)).toBe(9);
        expect(patch.modules[0].params).toEqual({ tempo: 140, tempoSet: true });
    });

    it('retries an immediate update with what the mixers changed in its first submission', () => {
        const patch: PatchGraph = { ...patchOf(), mixer: mixerOf(false) };
        const engine = engineWith({}, 7, mixerOf(true));
        expect(prepareRetry(engine, patch, 5, false, 3)).toBe(7);
        expect(engine.mixerSpec).toHaveBeenCalledWith(5);
        expect(patch.mixer).toEqual(mixerOf(true));
    });

    it('sends an update that waits for a bar again unchanged with its own stamp', () => {
        const sent = (): PatchGraph => ({
            ...patchOf(),
            mixer: mixerOf(false),
        });
        const patch = sent();
        const engine = engineWith({ knob: { value: 0.9 } }, 7, mixerOf(true));
        expect(prepareRetry(engine, patch, 5, true, 3)).toBe(3);
        expect(engine.getModuleParams).not.toHaveBeenCalled();
        expect(engine.mixerSpec).not.toHaveBeenCalled();
        expect(engine.beginPatchUpdate).not.toHaveBeenCalled();
        expect(patch).toEqual(sent());
    });
});

describe('stampToSend', () => {
    const engine = { beginPatchUpdate: () => 9 };

    it('applies the edits made while a patch of the playing buffer compiled', () => {
        expect(stampToSend(engine, false, 4)).toBe(4);
    });

    it('applies none of them to a patch of another buffer', () => {
        expect(stampToSend(engine, true, 4)).toBe(9);
    });
});
