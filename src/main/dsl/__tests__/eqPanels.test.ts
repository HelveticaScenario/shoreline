/**
 * Tests for EQ panel emission: the panel defs beside the patch,
 * their source anchors, and the headless spectrum scopes inside it.
 */

import { describe, expect, test } from 'vitest';
import { EQ_SPECTRUM_MS_PER_FRAME } from '../../../shared/dsl/eqPanelTypes';
import type { ScopeWithLocation } from '../GraphBuilder';
import { runPatch } from './runPatch';

describe('eq panels', () => {
    test('a panel sits at each $eq callee unless ui: false', () => {
        const source = `const sig = $saw('c2')
out: $eq(sig, {
    sections: [{ type: 'lowShelf', freq: '150hz', gain: 3 }],
    adaptiveQ: false,
})
out2: $eq(sig, { sections: [{ freq: 0 }], ui: false })`;
        const result = runPatch(source);
        expect(result.eqPanels).toHaveLength(1);
        const [panel] = result.eqPanels;
        expect(panel.key).toBe(`eq:${panel.moduleId}`);
        expect(panel.sourceLocation).toEqual(panel.zoneLocation);
        expect(source.slice(panel.sourceLocation!.offset)).toMatch(
            /^\$eq\(sig, \{\n/,
        );

        const module = result.patch.modules.find(
            (m) => m.id === panel.moduleId,
        )!;
        expect(module.moduleType).toBe('$eq');

        expect(panel.zoneLocation!.line).toBe(2);
        expect(result.callEndLines[panel.zoneLocation!.offset]).toBe(5);
    });

    test('anchors on line 1 too', () => {
        const source = `out: $eq($saw('c2'), { ui: true })`;
        const [panel] = runPatch(source).eqPanels;
        expect(source.slice(panel.sourceLocation!.offset)).toMatch(/^\$eq\(/);
    });

    test('the chain form anchors at its eq method name', () => {
        const source = `out: $saw('c2').eq({ ui: true })`;
        const [panel] = runPatch(source).eqPanels;
        expect(source.slice(panel.sourceLocation!.offset)).toMatch(/^eq\(\{/);
    });

    test('a shared list gets a headless full-rate scope on lane 0', () => {
        const result = runPatch(
            `out: $eq($saw(['c2', 'c3']), { sections: [{ freq: 0 }], ui: true })`,
        );
        const [panel] = result.eqPanels;
        const feeds = (result.patch.scopes as ScopeWithLocation[]).filter(
            (s) => s.headless,
        );
        expect(feeds).toHaveLength(1);
        expect(feeds[0]).toMatchObject({
            lanes: [{ lane: 0, moduleId: panel.moduleId, portName: 'output' }],
            msPerFrame: EQ_SPECTRUM_MS_PER_FRAME,
        });
        expect(panel.spectrum).toEqual({
            lanes: [0],
            moduleId: panel.moduleId,
            msPerFrame: EQ_SPECTRUM_MS_PER_FRAME,
            portName: 'output',
        });
    });

    test('per-lane lists get one feed per list lane', () => {
        const result = runPatch(`out: $eq($saw('c2'), {
            sections: [[{ freq: 0 }], [{ freq: 1 }]],
            ui: true,
        })`);
        const [panel] = result.eqPanels;
        expect(panel.spectrum.lanes).toEqual([0, 1]);
        const feeds = (result.patch.scopes as ScopeWithLocation[]).filter(
            (s) => s.headless,
        );
        expect(feeds.map((f) => f.lanes[0].lane)).toEqual([0, 1]);
    });

    test('eqs sharing a call site keep zone placement but are not editable', () => {
        const result = runPatch(`
            const band = (s) => $eq(s, { ui: true })
            out: band($saw('c2'))
            out2: band($saw('c3'))
        `);
        expect(result.eqPanels).toHaveLength(2);
        for (const panel of result.eqPanels) {
            expect(panel.sourceLocation).toBeUndefined();
            expect(panel.zoneLocation).toBeDefined();
        }
    });

    test('ui: false, no panels or feeds', () => {
        const result = runPatch(
            `out: $eq($saw('c2'), { sections: [{ freq: 0 }], ui: false })`,
        );
        expect(result.eqPanels).toEqual([]);
        expect(
            (result.patch.scopes as ScopeWithLocation[]).some(
                (s) => s.headless,
            ),
        ).toBe(false);
    });
});
