import { describe, expect, it } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import * as Y from 'yjs';
import type { SemanticControlIntent } from '../../../shared/sessionTypes';
import { computeSemanticControlCommit } from '../controlCommit';
import { WorkspaceDocStore } from '../workspaceDoc';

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

    it('clamps slider values to [min, max] and rejects non-finite numbers', () => {
        const initial = [
            "const cutoff = $slider('Cutoff', 1, 0, 5)",
            'bass: $saw(cutoff)',
        ].join('\n');

        const clamped = computeSemanticControlCommit(initial, {
            bufferPath: 'main.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: 99,
        });
        expect(clamped.result.applied).toBe(true);
        expect(clamped.nextSource).toContain("$slider('Cutoff', 5, 0, 5)");

        const invalid = computeSemanticControlCommit(initial, {
            bufferPath: 'main.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: Number.NaN,
        });
        expect(invalid.result.applied).toBe(false);
        expect(invalid.result.reason).toBe('invalid');
    });

    it('composes concurrent mixer gain, pan, mute+solo, send, unity/pan reset, and main gain cleanly', () => {
        const initial = [
            'reverb: $bus($reverb($in))',
            "lead: $sine('c4')",
            "bass: $saw('c2')",
        ].join('\n');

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
                action: { prop: 'mute', type: 'state', value: true },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { prop: 'solo', type: 'state', value: true },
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

        // Both mute (_) and solo (S_) flags are preserved concurrently!
        expect(after).toContain('S__bass:');
        expect(after).toContain('gain: 4.2');
        expect(after).toContain('pan: -0.5');
        expect(after).toContain('sends: [reverb, 2.5]');
        expect(after).toContain('$setMainGain(4.5)');

        // Resetting gain and pan to null removes those options cleanly.
        const reset = applySequence(after, [
            {
                action: { type: 'gain', value: null },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { type: 'pan', value: null },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            {
                action: { prop: 'mute', type: 'state', value: false },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
        ]);
        expect(reset).toContain('S_bass:');
        expect(reset).not.toContain('gain: 4.2');
        expect(reset).not.toContain('pan: -0.5');
        expect(reset).toContain('sends: [reverb, 2.5]');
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

    it('updates inline EQ, EQ lane ops, keyframes (including curve + stale guard), and scope controls cleanly', () => {
        const initial = [
            "const s = $saw('c2')",
            "const eq = $eq(s, { sections: [{ type: 'bell', freq: 1000, gain: 0, q: 1 }] })",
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
                expectedCount: 3,
                kind: 'keyframes',
                ops: [
                    {
                        field: 'value',
                        index: 1,
                        kind: 'setLiteral',
                        text: '2.5',
                    },
                    {
                        kind: 'structural',
                        op: { index: 0, kind: 'curve', numbers: ['0.25'] },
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
        expect(after).toContain('0.25');
        expect(after).toContain('height: 140');
        expect(after).toContain("timebase: 'beat'");

        // Stale keyframes expectedCount is rejected cleanly instead of mutating the wrong point.
        const staleKf = computeSemanticControlCommit(after, {
            bufferPath: 'main.sl',
            callIndex: 0,
            expectedCount: 99,
            kind: 'keyframes',
            ops: [
                {
                    field: 'value',
                    index: 1,
                    kind: 'setLiteral',
                    text: '4',
                },
            ],
        });
        expect(staleKf.result.applied).toBe(false);
        expect(staleKf.result.reason).toBe('stale');

        // EQ lane split op transitions single section list into per-lane lists cleanly.
        const laneSplit = computeSemanticControlCommit(after, {
            bufferPath: 'main.sl',
            callIndex: 0,
            kind: 'eq',
            laneOp: { listCount: 0, op: { kind: 'split' } },
            ops: [],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(laneSplit.result.applied).toBe(true);
        assertWellFormed(laneSplit.nextSource!);
    });

    it('rejects malicious or syntactically invalid raw literal payloads in EQ and keyframes', () => {
        const initial = [
            "const s = $saw('c2')",
            "const eq = $eq(s, { sections: [{ type: 'bell', freq: 1000, gain: 0, q: 1 }] })",
            'const env = $keyframes([0, [1, 0.5], 0])',
            'out: eq',
        ].join('\n');

        const badEq = computeSemanticControlCommit(initial, {
            bufferPath: 'main.sl',
            callIndex: 0,
            kind: 'eq',
            ops: [
                {
                    field: 'freq',
                    index: 0,
                    kind: 'set',
                    value: { text: '1000, evil: () => 1' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(badEq.result.applied).toBe(false);
        expect(badEq.result.reason).toBe('invalid');

        const badKf = computeSemanticControlCommit(initial, {
            bufferPath: 'main.sl',
            callIndex: 0,
            expectedCount: 3,
            kind: 'keyframes',
            ops: [
                {
                    field: 'value',
                    index: 1,
                    kind: 'setLiteral',
                    text: '1); process.exit(1',
                },
            ],
        });
        expect(badKf.result.applied).toBe(false);
        expect(badKf.result.reason).toBe('invalid');
    });

    it('emits surgical per-op edits that merge cleanly in Yjs with concurrent typing on other lines', () => {
        const initial = [
            "const cutoff = $slider('Cutoff', 1, 0, 5)",
            '// comment line in the middle',
            'bass: $saw(cutoff).track({ gain: 5 })',
        ].join('\n');

        const store = new WorkspaceDocStore({
            onNetworkUpdate: () => {},
            onRendererUpdate: () => {},
        });
        const hostTracked = store.ensureDoc('main.sl', initial);

        // Simulate a peer with an independent Y.Doc editing the comment line concurrently.
        const peerDoc = new Y.Doc();
        Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(hostTracked.doc));
        const commentIdx = initial.indexOf('middle');
        peerDoc
            .getText('content')
            .insert(commentIdx + 'middle'.length, ' (edited)');
        const peerUpdate = Y.encodeStateAsUpdate(peerDoc);

        // Host commits a slider change via surgical edits while peer's edit is in flight.
        const commit = computeSemanticControlCommit(initial, {
            bufferPath: 'main.sl',
            group: [],
            kind: 'slider',
            label: 'Cutoff',
            value: 3.5,
        });
        expect(commit.result.applied).toBe(true);
        expect(commit.edits && commit.edits.length > 0).toBe(true);
        store.applyHostAtomicEdits('main.sl', commit.edits!);

        // Now merge the concurrent peer update into host and host update into peer.
        store.applyRemoteUpdate('main.sl', peerUpdate);
        Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(hostTracked.doc));

        const merged = store.getContent('main.sl')!;
        expect(merged).toBe(peerDoc.getText('content').toJSON());
        expect(merged).toContain("$slider('Cutoff', 3.5, 0, 5)");
        expect(merged).toContain('// comment line in the middle (edited)');
        assertWellFormed(merged);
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
