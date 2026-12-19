import type { PatchGraph } from '@modular/core';
import { describe, expect, it } from 'vitest';
import type { CompiledVideoShader } from '../../shared/video/videoGraph';
import { enginePlacer, isSameSource } from '../enginePlacement';
import { UpdateLedger } from '../updateLedger';
import { VideoTapSlots } from '../videoTapSlots';
import { recordWhole, wholeOutcomes } from './updateLedgerFixture';

/** A patch whose taps read `sources` (module ids) on DSL slots 0, 1, ... */
const patchOf = (...sources: string[]): PatchGraph =>
    ({
        modules: sources.map((module, slot) => ({
            id: `_videoTap-${slot}`,
            moduleType: '_videoTap',
            params: {
                input: { lane: 0, module, port: 'output', type: 'cable' },
                slot,
            },
        })),
        scopes: [],
    }) as unknown as PatchGraph;

/** A shader with one uniform reading DSL tap `tap`. */
const shaderReading = (tap: number): CompiledVideoShader =>
    ({
        histories: [],
        uniforms: [{ kind: 'tap', slot: 0, tap, value: 0 }],
    }) as unknown as CompiledVideoShader;

const slotOfSignal = (patch: PatchGraph, module: string) =>
    (
        patch.modules.find(
            (m) =>
                (m.params as { input: { module: string } }).input.module ===
                module,
        )!.params as { slot: number }
    ).slot;

describe('enginePlacer', () => {
    it('places again from the DSL tap numbers, so the shader reads the same signal', () => {
        const videoTapSlots = new VideoTapSlots();
        const ledger = new UpdateLedger(
            wholeOutcomes({ applied: 1, cancelled: 0 }),
        );
        const playing = patchOf('a');
        videoTapSlots.assign(playing, null, null, {});
        recordWhole(ledger, 'song', '', 1, { graph: playing });
        const host = {
            ledger,
            remapOptions: {},
            synth: {
                getTransportState: () =>
                    ({
                        lastAppliedUpdateId: 1,
                        lastCancelledUpdateId: 0,
                    }) as never,
            },
            videoTapSlots,
        };

        const patch = patchOf('b', 'a');
        const place = enginePlacer(
            host,
            patch,
            shaderReading(1),
            isSameSource('song'),
        );
        place();
        const { placedVideo, reconciled } = place();

        expect(reconciled).toBe(true);
        const uniform = placedVideo!.uniforms[0] as { tap: number };
        expect(uniform.tap).toBe(slotOfSignal(patch, 'a'));
        expect(slotOfSignal(patch, 'a')).toBe(slotOfSignal(playing, 'a'));
    });
});
