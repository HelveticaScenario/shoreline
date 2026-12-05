import { beforeEach, describe, expect, it } from 'vitest';

import { contextOver } from '../inlinePanel/__tests__/panelHarness';
import { stubFrames } from '../app/__tests__/stubFrames';
import { eqOn, eqPanel as makePanel } from './__tests__/eqHarness';
import { addSection, changeSection, replayChanges } from './eqPanelOps';
import type { RawEqParams } from './eqPanelModel';
import type { PanelRuntime } from './eqPanelRuntime';

const oneBand = (): RawEqParams => ({
    input: 0,
    sections: [{ freq: '1000hz', gain: 3, type: 'peak' }],
});

beforeEach(() => void stubFrames());

describe('panel changes', () => {
    it('logs each section change for a queued run to replay', () => {
        const { ctx } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'move', false);
        changeSection(ctx, panel, 0, { freqHz: 2000 }, 'commit', false);
        const [entry] = [...panel.changeLog.values()];
        expect(panel.changeLog.size).toBe(1);
        expect(entry).toMatchObject({
            change: { freqHz: 2000, gainDb: 6 },
            codeOnly: false,
            index: 0,
            list: 0,
        });
    });

    it('replays logged changes onto a queued run’s params and sends them', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'commit', false);
        const changes = [...panel.changeLog.values()];
        // The queued run was compiled before the change.
        panel.params = oneBand();
        sent.length = 0;
        replayChanges(ctx, panel, changes);
        expect(panel.params.sections[0]).toMatchObject({ gain: 6 });
        expect(sent).toHaveLength(1);
    });

    it('replays code-only changes as ghosts, not engine values', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        replayChanges(ctx, panel, [
            {
                change: { gainDb: 9 },
                codeOnly: true,
                index: 0,
                list: 0,
                seq: 1,
            },
        ]);
        expect(panel.params.sections[0]).toMatchObject({ gain: 3 });
        expect(panel.ghosts.get('0:0')).toEqual({ gainDb: 9 });
        expect(sent).toHaveLength(0);
    });

    it('leaves the engine alone when an add cannot reach the code', () => {
        const source = "bass: $eq($saw('c2'), { sections: [] })\n";
        const { ctx, panel, sent, type } = eqOn(source, {
            sections: [{ freq: '1000hz', gain: 3, type: 'peak' }],
        });
        const call = source.indexOf('$eq');
        type(call, '', source.indexOf('\n'));
        addSection(ctx, panel, 500, 0);
        expect(panel.params.sections).toHaveLength(1);
        expect(sent).toEqual([]);
        expect(panel.notice).toBe('call not found in the code — run to resync');
    });

    it('adds live-only when the call cannot be edited', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        addSection(ctx, panel, 500, 0);
        expect(panel.params.sections).toHaveLength(2);
        expect(sent).toHaveLength(1);
        expect(panel.structureSeq).toBeGreaterThan(0);
    });
});
