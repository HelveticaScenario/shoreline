import { describe, expect, it } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { computeSemanticControlCommit } from '../controlCommit';

function assertWellFormed(source: string): void {
    const parsed = parseShoreline(source, { cache: false, recover: false });
    expect(parsed.broken).toHaveLength(0);
    expect(parsed.recovered).toBe(false);
}

function applySequence(
    initial: string,
    intents: SemanticControlIntent[],
): string {
    let current = initial;
    for (const intent of intents) {
        const res = computeSemanticControlCommit(current, intent);
        if (res.result.applied && res.nextSource !== undefined) {
            current = res.nextSource;
        }
        assertWellFormed(current);
    }
    return current;
}

describe('computeSemanticControlCommit', () => {
    it('updates slider, toggle button, and group collapse without corrupting code', () => {
        const initial = [
            "const g = $cGroup('Filter')",
            "const cutoff = $slider('Cutoff', 0.5, 0, 5, g)",
            "const bypass = $toggleBtn('Bypass', false, g)",
            'bass: $saw(cutoff)',
        ].join('\n');

        const after = applySequence(initial, [
            {
                bufferPath: 'main.sl',
                group: ['Filter'],
                kind: 'slider',
                label: 'Cutoff',
                value: 2.75,
            },
            {
                bufferPath: 'main.sl',
                group: ['Filter'],
                kind: 'button',
                label: 'Bypass',
                pressed: true,
            },
            {
                bufferPath: 'main.sl',
                group: [],
                kind: 'groupCollapse',
                label: 'Filter',
                collapsed: true,
            },
        ]);

        expect(after).toContain(
            "const cutoff = $slider('Cutoff', 2.75, 0, 5, g)",
        );
        expect(after).toContain("const bypass = $toggleBtn('Bypass', true, g)");
        expect(after).toContain('collapsed: true');
    });

    it('composes concurrent mixer gain, pan, mute, solo, send, and main gain cleanly', () => {
        const initial = ['reverb: $bus($reverb($in))', "bass: $saw('c2')"].join(
            '\n',
        );

        const after = applySequence(initial, [
            {
                action: { type: 'gain', value: 4.2 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { type: 'pan', value: -0.5 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { target: 'reverb', type: 'send', value: 2.5 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { state: { mute: true, solo: false }, type: 'state' },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { type: 'gain', value: 4.5 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                main: true,
                trackKey: 'main',
            },
        ]);

        expect(after).toContain('_bass:');
        expect(after).toContain('gain: 4.2');
        expect(after).toContain('pan: -0.5');
        expect(after).toContain('sends: [reverb, 2.5]');
        expect(after).toContain('$setMainGain(4.5)');
    });

    it('handles overlapping updates to the same slider and track gain as last-write-wins without malformed syntax', () => {
        const initial = [
            "const cut = $slider('Cut', 1, 0, 5)",
            "bass: $saw('c2').track({ gain: 5 })",
        ].join('\n');

        const intents: SemanticControlIntent[] = [];
        for (let i = 0; i < 20; i++) {
            intents.push({
                bufferPath: 'main.sl',
                group: [],
                kind: 'slider',
                label: 'Cut',
                value: Number(((i * 0.23) % 5).toFixed(2)),
            });
            intents.push({
                action: {
                    type: i % 2 === 0 ? 'gain' : 'pan',
                    value:
                        i % 2 === 0
                            ? Number((3 + (i % 3) * 0.5).toFixed(2))
                            : Number(((i % 5) - 2) * 0.25),
                },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            });
        }

        const after = applySequence(initial, intents);
        expect(after).toContain("$slider('Cut',");
        expect(after).toContain('gain:');
        expect(after).toContain('pan:');
    });

    it('updates inline EQ, keyframes, and scope controls cleanly', () => {
        const initial = [
            "const s = $saw('c2')",
            'const eq = $eq(s, { sections: [{ type: "bell", freq: 1000, gain: 0, q: 1 }] })',
            'const env = $keyframes([0, [1, 0.5], 0])',
            'out: eq.scope({ height: 80 })',
        ].join('\n');

        const after = applySequence(initial, [
            {
                bufferPath: 'main.sl',
                callIndex: 0,
                kind: 'eq',
                ops: [
                    {
                        field: 'freq',
                        index: 0,
                        kind: 'set',
                        value: { text: '1800' },
                    },
                    {
                        field: 'gain',
                        index: 0,
                        kind: 'set',
                        value: { text: '3.5' },
                    },
                ],
                target: { count: 1, list: null, listCount: 0 },
            },
            {
                bufferPath: 'main.sl',
                callIndex: 0,
                kind: 'keyframes',
                ops: [
                    {
                        field: 'value',
                        index: 1,
                        kind: 'setLiteral',
                        text: '2.5',
                    },
                ],
            },
            {
                bufferPath: 'main.sl',
                kind: 'scope',
                patch: { height: 140, timebase: 'beat' },
                scopeIndex: 0,
            },
        ]);

        expect(after).toContain('freq: 1800');
        expect(after).toContain('gain: 3.5');
        expect(after).toContain('[2.5, 0.5]');
        expect(after).toContain('height: 140');
        expect(after).toContain("timebase: 'beat'");
    });

    it('cleanly drops stale commits when a control or track was deleted', () => {
        const source = "lead: $sine('c4')";
        const sliderRes = computeSemanticControlCommit(source, {
            bufferPath: 'main.sl',
            group: [],
            kind: 'slider',
            label: 'Deleted',
            value: 3,
        });
        expect(sliderRes.result.applied).toBe(false);
        expect(sliderRes.result.reason).toBe('missing');

        const trackRes = computeSemanticControlCommit(source, {
            action: { type: 'gain', value: 2 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'ghostTrack',
        });
        expect(trackRes.result.applied).toBe(false);
        expect(trackRes.result.reason).toBe('missing');
    });
});
