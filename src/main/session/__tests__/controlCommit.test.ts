import { describe, expect, it } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import * as Y from 'yjs';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from '../../../shared/sessionTypes';
import { computeSemanticControlCommit } from '../../../shared/controlCommit';
import {
    applyLiveControlIntentToSlotSources,
    controlApplyEventToIntent,
} from '../../../shared/liveControlSlotSync';
import { WorkspaceDocStore } from '../workspaceDoc';

/** Folds a settled control event into the committed slot sources. */
function syncEvent(
    committed: ReadonlyMap<string, string>,
    event: SessionControlApplyEvent,
) {
    const intent = controlApplyEventToIntent(event);
    return intent
        ? applyLiveControlIntentToSlotSources(committed, intent)
        : null;
}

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
            group: ['cutoff'],
            kind: 'slider',
            label: 'Cutoff',
            value: 99,
        });
        expect(clamped.result.applied).toBe(true);
        expect(clamped.nextSource).toContain("$slider('Cutoff', 5, 0, 5)");

        const invalid = computeSemanticControlCommit(initial, {
            bufferPath: 'main.sl',
            group: ['cutoff'],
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

        let after = applySequence(initial, [
            {
                anchorOffset: initial.indexOf('$eq('),
                bufferPath: 'main.sl',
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
        ]);
        after = applySequence(after, [
            {
                anchorOffset: after.indexOf('$keyframes('),
                bufferPath: 'main.sl',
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
        ]);
        after = applySequence(after, [
            {
                anchorOffset: after.indexOf('.scope(') + 1,
                bufferPath: 'main.sl',
                kind: 'scope',
                patch: { height: 140, timebase: 'beat' },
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
            anchorOffset: after.indexOf('$keyframes('),
            bufferPath: 'main.sl',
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
            anchorOffset: after.indexOf('$eq('),
            bufferPath: 'main.sl',
            kind: 'eq',
            laneOp: { listCount: 0, op: { kind: 'split' } },
            ops: [],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(laneSplit.result.applied).toBe(true);
        assertWellFormed(laneSplit.nextSource!);
    });

    it('tracks call-site anchors through Y.RelativePosition even when a peer inserts another call above', () => {
        const initial = [
            "const s = $saw('c2')",
            "const eq = $eq(s, { sections: [{ type: 'bell', freq: 1000, gain: 0, q: 1 }] })",
            'out: eq',
        ].join('\n');

        const store = new WorkspaceDocStore({
            onNetworkUpdate: () => {},
            onRendererUpdate: () => {},
        });
        const tracked = store.ensureDoc('main.sl', initial);
        const origOffset = initial.indexOf('$eq(');
        const relPos = Array.from(
            Y.encodeRelativePosition(
                Y.createRelativePositionFromTypeIndex(tracked.text, origOffset),
            ),
        );

        // Another peer inserts a brand-new $eq call ABOVE the original one.
        tracked.doc.transact(() => {
            tracked.text.insert(
                0,
                "const firstEq = $eq($sine('c3'), { sections: [{ type: 'bell', freq: 200, gain: 0, q: 1 }] })\n",
            );
        }, 'remote');

        const updatedSource = store.getContent('main.sl')!;
        const resolvedAnchor = store.resolveRelativePosition('main.sl', relPos);
        expect(resolvedAnchor).not.toBeNull();
        expect(updatedSource.slice(resolvedAnchor!, resolvedAnchor! + 4)).toBe(
            '$eq(',
        );

        const commit = computeSemanticControlCommit(
            updatedSource,
            {
                anchorOffset: origOffset,
                anchorRelPos: relPos,
                bufferPath: 'main.sl',
                kind: 'eq',
                ops: [
                    {
                        field: 'freq',
                        index: 0,
                        kind: 'set',
                        value: { text: '2400' },
                    },
                ],
                target: { count: 1, list: null, listCount: 0 },
            },
            { resolvedAnchor: resolvedAnchor! },
        );
        expect(commit.result.applied).toBe(true);
        // First EQ stayed at 200; original second EQ moved to 2400!
        expect(commit.nextSource).toContain('freq: 200');
        expect(commit.nextSource).toContain('freq: 2400');
        assertWellFormed(commit.nextSource!);
    });

    it('rejects malicious or syntactically invalid payloads across mixer, EQ, keyframes, and scope', () => {
        const initial = [
            'reverb: $bus($reverb($in))',
            "const s = $saw('c2')",
            "const eq = $eq(s, { sections: [{ type: 'bell', freq: 1000, gain: 0, q: 1 }] })",
            'const env = $keyframes([0, [1, 0.5], 0])',
            'out: eq.scope({ height: 80 })',
        ].join('\n');

        const badEq = computeSemanticControlCommit(initial, {
            anchorOffset: initial.indexOf('$eq('),
            bufferPath: 'main.sl',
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

        const badEqField = computeSemanticControlCommit(initial, {
            anchorOffset: initial.indexOf('$eq('),
            bufferPath: 'main.sl',
            kind: 'eq',
            ops: [
                {
                    field: '__proto__' as never,
                    index: 0,
                    kind: 'set',
                    value: { text: '1000' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(badEqField.result.applied).toBe(false);
        expect(badEqField.result.reason).toBe('invalid');

        const badKf = computeSemanticControlCommit(initial, {
            anchorOffset: initial.indexOf('$keyframes('),
            bufferPath: 'main.sl',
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

        const oomSplit = computeSemanticControlCommit(initial, {
            anchorOffset: initial.indexOf('$keyframes('),
            bufferPath: 'main.sl',
            expectedCount: 3,
            kind: 'keyframes',
            ops: [
                {
                    kind: 'structural',
                    op: { index: 0, kind: 'split', lanes: 1_000_000 },
                },
            ],
        });
        expect(oomSplit.result.applied).toBe(false);
        expect(oomSplit.result.reason).toBe('invalid');

        const badSendTarget = computeSemanticControlCommit(initial, {
            action: { target: 'evil()', type: 'send', value: 2 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'out',
        });
        expect(badSendTarget.result.applied).toBe(false);
        expect(badSendTarget.result.reason).toBe('invalid');

        const badScope = computeSemanticControlCommit(initial, {
            anchorOffset: initial.indexOf('.scope(') + 1,
            bufferPath: 'main.sl',
            kind: 'scope',
            patch: { triggerSource: 'evil' as never },
        });
        expect(badScope.result.applied).toBe(false);
        expect(badScope.result.reason).toBe('invalid');
    });

    it('reports dropsTrack when resetting the last .track() option and honors fromTrackOverride', () => {
        const initial = "bass: $saw('c2').track({ gain: 3.5 })";
        const first = computeSemanticControlCommit(initial, {
            action: { fromTrack: true, type: 'gain', value: null },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'bass',
        });
        expect(first.result.applied).toBe(true);
        expect(first.result.dropsTrack).toBe(true);
        expect(first.nextSource).toBe("bass: $saw('c2')");

        // Second commit sent with stale `fromTrack: true`, overridden by Host tracking.
        const second = computeSemanticControlCommit(
            first.nextSource!,
            {
                action: { fromTrack: true, type: 'pan', value: -0.5 },
                bufferPath: 'main.sl',
                kind: 'mixer',
                trackKey: 'bass',
            },
            { fromTrackOverride: false },
        );
        expect(second.result.applied).toBe(true);
        expect(second.nextSource).toContain('pan: -0.5');
        assertWellFormed(second.nextSource!);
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
            group: ['cutoff'],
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

    it('rejects comment/newline smuggling in EQ and keyframe literals and non-bus sends', () => {
        const source = [
            "const eq = $eq($saw('c2'), { sections: [{ type: 'bell', freq: 1000, gain: 0, q: 1 }] })",
            'const env = $keyframes([0, [1, 0.5], 0])',
            "bass: $saw('c2')",
        ].join('\n');

        const eqSmuggle = computeSemanticControlCommit(source, {
            anchorOffset: source.indexOf('$eq('),
            bufferPath: 'main.sl',
            kind: 'eq',
            ops: [
                {
                    field: 'freq',
                    index: 0,
                    kind: 'set',
                    value: { text: '1000 // evil\n' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(eqSmuggle.result.applied).toBe(false);
        expect(eqSmuggle.result.reason).toBe('invalid');

        const kfSmuggle = computeSemanticControlCommit(source, {
            anchorOffset: source.indexOf('$keyframes('),
            bufferPath: 'main.sl',
            expectedCount: 3,
            kind: 'keyframes',
            ops: [
                {
                    field: 'value',
                    index: 0,
                    kind: 'setLiteral',
                    text: '1 /* comment */',
                },
            ],
        });
        expect(kfSmuggle.result.applied).toBe(false);
        expect(kfSmuggle.result.reason).toBe('invalid');

        // Send targeting a non-bus identifier must be rejected.
        const badSend = computeSemanticControlCommit(source, {
            action: { target: 'notABus', type: 'send', value: 2 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'bass',
        });
        expect(badSend.result.applied).toBe(false);
        expect(badSend.result.reason).toBe('invalid');
    });

    it('passes syntax guard when a pre-existing error sits after a growing multi-op edit', () => {
        const source = [
            "const eq = $eq($saw('c2'), { sections: [{ type: 'bell', freq: 80, gain: 0, q: 1 }] })",
            'const broken = (',
        ].join('\n');

        const res = computeSemanticControlCommit(source, {
            anchorOffset: source.indexOf('$eq('),
            bufferPath: 'main.sl',
            kind: 'eq',
            ops: [
                {
                    field: 'freq',
                    index: 0,
                    kind: 'set',
                    value: { text: '12345' },
                },
                {
                    field: 'gain',
                    index: 0,
                    kind: 'set',
                    value: { text: '-6.25' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(res.result.applied).toBe(true);
        expect(res.nextSource).toContain('freq: 12345');
        expect(res.nextSource).toContain('gain: -6.25');
    });

    it('syncs live-applied UI controls into committed slot sources without clearing unrelated edits or code-only controls', () => {
        const committed = new Map<string, string>([
            ['const:g', "const g = $cGroup('Filter')"],
            ['track:reverb', 'reverb: $bus($reverb($in))'],
            [
                'track:bass',
                "bass: $saw('c2').lpf($slider('cut', 100, 0, 1000, g)).eq({ sections: [{ type: 'bell', freq: 500, gain: 0, q: 1 }] })",
            ],
            ['track:lead', "lead: $sine('e4').gain($toggleBtn('on', false))"],
            ['const:env', 'const env = $keyframes([0, [1, 0.5], 0])'],
            ['setting:$setMainGain', '$setMainGain(5)'],
        ]);

        // 1. Live mute updates track:bass committed source cleanly.
        const muted = applyLiveControlIntentToSlotSources(committed, {
            action: { prop: 'mute', type: 'state', value: true },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'bass',
        });
        expect(muted?.slotId).toBe('track:bass');
        expect(muted?.nextSourceText).toMatch(/^_bass: /);
        // Unrelated note `'c2'` in committed baseline is untouched, so a manual
        // edit to `'d2'` stays dirty while the mute prefix is clean.
        expect(muted?.nextSourceText).toContain("$saw('c2')");

        // 1b. Cross-slot bus send resolves `reverb: $bus(...)` cleanly!
        const sendSync = applyLiveControlIntentToSlotSources(committed, {
            action: { target: 'reverb', type: 'send', value: 2.5 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            trackKey: 'lead',
        });
        expect(sendSync?.slotId).toBe('track:lead');
        expect(sendSync?.nextSourceText).toContain('sends: [reverb, 2.5]');

        // 2. Code-only mixer or slider edits MUST NOT touch committedSources.
        expect(
            applyLiveControlIntentToSlotSources(committed, {
                action: { prop: 'mute', type: 'state', value: true },
                bufferPath: 'main.sl',
                codeOnly: true,
                kind: 'mixer',
                trackKey: 'bass',
            }),
        ).toBeNull();
        expect(
            applyLiveControlIntentToSlotSources(committed, {
                bufferPath: 'main.sl',
                codeOnly: true,
                group: ['Filter'],
                kind: 'slider',
                label: 'cut',
                value: 800,
            }),
        ).toBeNull();

        // 3. Live cross-slot $cGroup $slider, auto-grouped $toggleBtn, main gain,
        //    EQ, and keyframes all sync cleanly.
        const sliderSync = syncEvent(committed, {
            bufferPath: 'main.sl',
            group: ['Filter'],
            kind: 'slider',
            label: 'cut',
            live: false,
            value: 650,
        });
        expect(sliderSync?.slotId).toBe('track:bass');
        expect(sliderSync?.nextSourceText).toContain("$slider('cut', 650,");

        const btnSync = syncEvent(committed, {
            bufferPath: 'main.sl',
            group: ['lead'],
            kind: 'button',
            label: 'on',
            mode: 'toggle',
            pressed: true,
        });
        expect(btnSync?.slotId).toBe('track:lead');
        expect(btnSync?.nextSourceText).toContain("$toggleBtn('on', true)");

        const mainGainSync = syncEvent(committed, {
            action: { type: 'gain', value: 4.5 },
            bufferPath: 'main.sl',
            kind: 'mixer',
            live: false,
            main: true,
            trackKey: 'main',
        });
        expect(mainGainSync?.slotId).toBe('setting:$setMainGain');
        expect(mainGainSync?.nextSourceText).toBe('$setMainGain(4.5)');

        const eqSync = applyLiveControlIntentToSlotSources(committed, {
            anchorOffset: 0,
            bufferPath: 'main.sl',
            kind: 'eq',
            ops: [
                {
                    field: 'freq',
                    index: 0,
                    kind: 'set',
                    value: { text: '1200' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        });
        expect(eqSync?.slotId).toBe('track:bass');
        expect(eqSync?.nextSourceText).toContain('freq: 1200');

        const kfSync = applyLiveControlIntentToSlotSources(committed, {
            anchorOffset: 0,
            bufferPath: 'main.sl',
            expectedCount: 3,
            kind: 'keyframes',
            ops: [
                {
                    field: 'value',
                    index: 1,
                    kind: 'setLiteral',
                    text: '2.5',
                },
            ],
        });
        expect(kfSync?.slotId).toBe('const:env');
        expect(kfSync?.nextSourceText).toContain('[2.5, 0.5]');
    });

    it('syncs an EQ edit into the slot whose call the peer edited, never another slot with an EQ', () => {
        const a =
            "a: $saw('c').eq({ sections: [{ type: 'bell', freq: 500, gain: 0, q: 1 }] })";
        const b =
            "b: $saw('e').eq({ sections: [{ type: 'bell', freq: 700, gain: 0, q: 1 }] })";
        const committed = new Map<string, string>([
            ['track:a', a],
            ['track:b', b],
        ]);
        const live = `${a}\n${b}`;
        const intent = {
            anchorOffset: live.lastIndexOf('eq('),
            bufferPath: 'main.sl',
            kind: 'eq' as const,
            ops: [
                {
                    field: 'freq' as const,
                    index: 0,
                    kind: 'set' as const,
                    value: { text: '1200' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        };

        const synced = applyLiveControlIntentToSlotSources(committed, intent, {
            liveAnchor: { offset: intent.anchorOffset, source: live },
        });
        expect(synced?.slotId).toBe('track:b');
        expect(synced?.nextSourceText).toContain('freq: 1200');

        // Without the live anchor several calls accept the ops, so none is chosen.
        expect(
            applyLiveControlIntentToSlotSources(committed, intent),
        ).toBeNull();
    });

    it('syncs an EQ edit only into the committed call that matches the live one', () => {
        const eqA =
            ".eq({ sections: [{ type: 'bell', freq: 500, gain: 0, q: 1 }] })";
        const eqB =
            ".eq({ sections: [{ type: 'bell', freq: 700, gain: 0, q: 1 }] })";
        const committedText = `pair: $mix([$saw('c')${eqA}, $saw('e')${eqB}])`;
        const committed = new Map([['track:pair', committedText]]);
        const editFreq = (live: string) => ({
            anchorOffset: live.lastIndexOf('eq('),
            bufferPath: 'main.sl',
            kind: 'eq' as const,
            ops: [
                {
                    field: 'freq' as const,
                    index: 0,
                    kind: 'set' as const,
                    value: { text: '1200' },
                },
            ],
            target: { count: 1, list: null, listCount: 0 },
        });

        const synced = applyLiveControlIntentToSlotSources(
            committed,
            editFreq(committedText),
            {
                liveAnchor: {
                    offset: committedText.lastIndexOf('eq('),
                    source: committedText,
                },
            },
        );
        expect(synced?.nextSourceText).toContain('freq: 500');
        expect(synced?.nextSourceText).toContain('freq: 1200');

        // The live slot dropped the first call without a run: its second
        // call is the committed second call, so no committed call matches.
        const live = `pair: $mix([$saw('c'), $saw('e')${eqB}])`;
        expect(
            applyLiveControlIntentToSlotSources(committed, editFreq(live), {
                liveAnchor: { offset: live.lastIndexOf('eq('), source: live },
            }),
        ).toBeNull();
    });
});
