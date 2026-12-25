import { beforeEach, describe, expect, it } from 'vitest';

import { contextOver } from '../inlinePanel/__tests__/panelHarness';
import { stubFrames } from '../app/__tests__/stubFrames';
import { eqOn, eqPanel as makePanel } from './__tests__/eqHarness';
import { addLane } from './eqLaneOps';
import { addSection, changeSection } from './eqPanelOps';
import type { RawEqParams } from './eqPanelModel';
import { ghostsAfterCommit, type PanelRuntime } from './eqPanelRuntime';

const oneBand = (): RawEqParams => ({
    input: 0,
    sections: [{ freq: '1000hz', gain: 3, type: 'peak' }],
});

let frames: ReturnType<typeof stubFrames>;
beforeEach(() => {
    frames = stubFrames();
});

describe('panel changes', () => {
    it('sends the engine only the values a change set', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'commit', false);
        frames.next();
        expect(sent).toEqual([
            [{ op: 'set', path: ['sections', 0, 'gain'], value: 6 }],
        ]);
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'commit', false);
        frames.next();
        expect(sent).toHaveLength(1);
    });

    it('keeps a code-only change out of the engine', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        changeSection(ctx, panel, 0, { gainDb: 9 }, 'commit', true);
        frames.next();
        expect(sent).toEqual([]);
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
        expect(sent).toEqual([
            [
                {
                    op: 'insert',
                    path: ['sections', 1],
                    value: panel.params.sections[1],
                },
            ],
        ]);
    });

    it('sends drags on a newly added band', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        addSection(ctx, panel, 500, 0);
        sent.length = 0;
        changeSection(ctx, panel, 1, { gainDb: 6 }, 'commit', false);
        frames.next();
        expect(sent).toEqual([
            [{ op: 'set', path: ['sections', 1, 'gain'], value: 6 }],
        ]);
    });

    it('sends drags after splitting into per-lane lists', () => {
        const { ctx, sent } = contextOver<PanelRuntime>(null);
        const panel = makePanel(oneBand());
        addLane(ctx, panel);
        sent.length = 0;
        changeSection(ctx, panel, 0, { gainDb: 6 }, 'commit', false);
        frames.next();
        expect(sent).toEqual([
            [{ op: 'set', path: ['sections', 1, 0, 'gain'], value: 6 }],
        ]);
    });
});

describe('a committed patch run', () => {
    const SOURCE =
        "bass: $eq($saw('c2'), { sections: [{ type: 'peak', freq: '1000hz', gain: 3 }] })\n";

    it('keeps the ghost of a code-only change its audio lacks', () => {
        const { ctx, panel } = eqOn(SOURCE, oneBand());
        changeSection(ctx, panel, 0, { gainDb: 9 }, 'commit', true);
        expect(
            ghostsAfterCommit(panel.ghosts, panel.params, oneBand()),
        ).toEqual(new Map([['0:0', { gainDb: 9 }]]));
    });

    it('drops the ghost of a code-only change its audio holds', () => {
        const { ctx, panel } = eqOn(SOURCE, oneBand());
        changeSection(ctx, panel, 0, { gainDb: 9 }, 'commit', true);
        const applied: RawEqParams = {
            input: 0,
            sections: [{ freq: '1000hz', gain: 9, type: 'peak' }],
        };
        expect(ghostsAfterCommit(panel.ghosts, panel.params, applied)).toEqual(
            new Map(),
        );
    });

    it('drops every ghost when its sections change in number', () => {
        const { ctx, panel } = eqOn(SOURCE, oneBand());
        changeSection(ctx, panel, 0, { gainDb: 9 }, 'commit', true);
        const added: RawEqParams = {
            input: 0,
            sections: [
                { freq: '1000hz', gain: 3, type: 'peak' },
                { freq: '200hz', gain: 0, type: 'peak' },
            ],
        };
        expect(ghostsAfterCommit(panel.ghosts, panel.params, added)).toEqual(
            new Map(),
        );
    });
});
