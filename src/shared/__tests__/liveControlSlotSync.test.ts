import { describe, expect, it } from 'vitest';
import { applyLiveControlIntentToSlotSources } from '../liveControlSlotSync';
import type { SemanticControlIntent } from '../sessionTypes';

const slotsOf = (slots: Record<string, string>) =>
    new Map(Object.entries(slots));

describe('a live control in the committed slots', () => {
    it('changes its own slot beside one that starts with a bracket', () => {
        const committed = slotsOf({
            'track:lead': "lead: $sine('c4')",
            'sideEffect:0': '(() => $setTempo(120))()',
            'track:bass': "bass: $saw('c2').track({ gain: 5 })",
        });
        const mute: SemanticControlIntent = {
            action: { prop: 'mute', type: 'state', value: true },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'bass',
        };
        expect(applyLiveControlIntentToSlotSources(committed, mute)).toEqual({
            nextSourceText: "_bass: $saw('c2').track({ gain: 5 })",
            slotId: 'track:bass',
        });
    });

    it('stays in its slot when the next one starts with a parenthesis', () => {
        const committed = slotsOf({
            'track:lead': "lead: $sine('c4')",
            'sideEffect:0': '(() => $setTempo(120))()',
        });
        expect(
            applyLiveControlIntentToSlotSources(committed, {
                action: { type: 'gain', value: 4 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'lead',
            }),
        ).toEqual({
            nextSourceText: "lead: $sine('c4').track({ gain: 4 })",
            slotId: 'track:lead',
        });
    });

    it('finds a slider in a slot that ends without a semicolon', () => {
        const committed = slotsOf({
            'const:notes': "const notes = [$slider('a', 1, 0, 5)]",
            'sideEffect:0': '[1, 2].forEach((n) => n)',
        });
        expect(
            applyLiveControlIntentToSlotSources(committed, {
                bufferPath: 'main.sl',
                group: ['notes'],
                kind: 'slider',
                label: 'a',
                value: 3,
            }),
        ).toEqual({
            nextSourceText: "const notes = [$slider('a', 3, 0, 5)]",
            slotId: 'const:notes',
        });
    });

    it('adds the main gain as a setting of its own', () => {
        const committed = slotsOf({ 'track:lead': "lead: $sine('c4')" });
        const changed = applyLiveControlIntentToSlotSources(committed, {
            action: { type: 'gain', value: 4 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            main: true,
            trackKey: '__main__',
        });
        expect(changed?.slotId).not.toBe('track:lead');
        expect(changed?.nextSourceText).toContain('$setMainGain(4)');
    });
});
