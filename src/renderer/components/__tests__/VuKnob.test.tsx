// @vitest-environment jsdom

import { act, createElement } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import type { MixerController } from '../../mixer/MixerController';
import type { RemoteControlLockInfo } from '../../session/sessionControlDrag';
import { Knob } from '../VuKnob';

const PEER = { color: '#5ec2f2', name: 'Ada' } as RemoteControlLockInfo;

test.each([false, true])(
    'a drag a peer takes over is cancelled, dropping its preview (code only: %s)',
    (codeOnly) => {
        const edits = { cancelDrag: vi.fn(), setControlLock: vi.fn() };
        const knobs = { change: vi.fn(), commit: vi.fn() };
        const mixer = {
            edits,
            knobs,
            meters: { registerKnob: vi.fn(), unregisterKnob: vi.fn() },
        } as unknown as MixerController;
        const show = (remoteLock: RemoteControlLockInfo | null) =>
            mount(
                createElement(Knob, {
                    className: '',
                    ghost: undefined,
                    id: 'pan',
                    locked: false,
                    mixer,
                    range: { max: 5, min: -5, origin: 0 },
                    remoteLock,
                    resetValue: 0,
                    step: 0.1,
                    title: 'pan',
                    trackKey: 'bass',
                    value: 0,
                }),
            ).querySelector<HTMLElement>('.vu-knob')!;
        const knob = show(null);
        knob.setPointerCapture = () => {};
        const pointer = (type: string, clientY: number) =>
            act(() => {
                knob.dispatchEvent(
                    new MouseEvent(type, {
                        bubbles: true,
                        clientY,
                        ctrlKey: codeOnly,
                        metaKey: codeOnly,
                    }),
                );
            });
        pointer('pointerdown', 100);
        pointer('pointermove', 90);
        expect(knobs.change).toHaveBeenCalledWith('bass', 'pan', 1, codeOnly);

        show(PEER);
        pointer('pointerup', 90);
        expect(edits.cancelDrag).toHaveBeenCalledWith('bass', 'pan');
        expect(knobs.commit).not.toHaveBeenCalled();
    },
);
