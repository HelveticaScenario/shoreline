import { describe, expect, it } from 'vitest';
import type { TapPlacement } from '@modular/core';
import type { CompiledVideoShader } from '../../shared/video/videoGraph';
import { VideoTapSlots } from '../videoTapSlots';

/** A shader reading every requested slot of `count` as history row and uniform. */
const shaderOf = (count: number): CompiledVideoShader =>
    ({
        histories: Array.from({ length: count }, (_, tap) => ({
            samples: 512,
            tap,
            trigger: false,
        })),
        uniforms: Array.from({ length: count }, (_, tap) => ({
            kind: 'tap',
            slot: tap,
            tap,
            value: 0,
        })),
    }) as unknown as CompiledVideoShader;

/** Taps requested on slots 0, 1, ... placed on `slots`, carried where marked. */
const placed = (...slots: [number, boolean][]): TapPlacement[] =>
    slots.map(([slot, carried], requestedSlot) => ({
        carried,
        requestedSlot,
        slot,
    }));

describe('VideoTapSlots', () => {
    it('renumbers the shader onto the slots the engine placed', () => {
        const slots = new VideoTapSlots();
        const shader = slots.place(
            placed([1, true], [0, true]),
            shaderOf(2),
            2,
            1,
        )!;
        expect(shader.histories.map((h) => h.tap)).toEqual([1, 0]);
        expect(
            shader.uniforms.map((u) => (u.kind === 'tap' ? u.tap : -1)),
        ).toEqual([1, 0]);
    });

    it('stamps a carried slot the same and a new signal afresh', () => {
        const slots = new VideoTapSlots();
        const before = slots.place(
            placed([0, false], [1, false]),
            shaderOf(2),
            1,
            null,
        )!;
        const after = slots.place(
            placed([0, true], [2, false]),
            shaderOf(2),
            2,
            1,
        )!;
        expect(after.tapStamps![0]).toBe(before.tapStamps![0]);
        expect(after.tapStamps![2]).not.toBe(0);
        expect(before.tapStamps).not.toContain(after.tapStamps![2]);
    });

    it('takes stamps from the update replaced, whatever was placed since', () => {
        const slots = new VideoTapSlots();
        const before = slots.place(
            placed([0, false], [1, false]),
            shaderOf(2),
            1,
            null,
        )!;
        // Update 2 was discarded while queued; update 3 replaces update 1.
        slots.place(placed([2, false], [3, false]), shaderOf(2), 2, 1);
        const after = slots.place(
            placed([1, true], [0, true]),
            shaderOf(2),
            3,
            1,
        )!;
        expect(after.tapStamps!.slice(0, 2)).toEqual(
            before.tapStamps!.slice(0, 2),
        );
    });

    it('marks the slots a shader does not use with stamp 0', () => {
        const slots = new VideoTapSlots();
        const shader = slots.place(placed([0, false]), shaderOf(1), 1, null)!;
        expect(shader.tapStamps![0]).not.toBe(0);
        expect(shader.tapStamps!.slice(1).every((s) => s === 0)).toBe(true);
    });

    it('gives every slot a new stamp when nothing carries over', () => {
        const slots = new VideoTapSlots();
        const before = slots.place(placed([0, false]), shaderOf(1), 1, null)!;
        const after = slots.place(placed([0, false]), shaderOf(1), 2, null)!;
        expect(after.tapStamps![0]).not.toBe(before.tapStamps![0]);
    });
});
