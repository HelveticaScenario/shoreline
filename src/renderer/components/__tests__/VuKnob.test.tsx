// @vitest-environment jsdom

import { act, createElement } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { mixerControlLockId } from '../../../shared/controlLockIds';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import { mount } from '../../__tests__/mount';
import type { MixerController } from '../../mixer/MixerController';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../session/sessionBridge';
import { Knob } from '../VuKnob';

const ALONE = getSessionBridgeState().snapshot;
const BUFFER = 'song.sl';

/** A session in which Ada holds the bass's pan. */
const PEER_HOLDS_PAN = {
    ...ALONE,
    controlLocks: {
        [BUFFER]: { [mixerControlLockId('bass', 'pan')]: { peerId: 'ada' } },
    },
    peers: [{ color: '#5ec2f2', id: 'ada', name: 'Ada' }],
    selfId: 'me',
    status: 'connected',
} as unknown as SessionSnapshot;

afterEach(() => act(() => setSessionSnapshot(ALONE)));

test.each([false, true])(
    'a drag a peer takes over is cancelled, dropping its preview (code only: %s)',
    (codeOnly) => {
        const edits = {
            cancelDrag: vi.fn(),
            getSessionBufferPath: () => BUFFER,
            setControlLock: vi.fn(),
        };
        const knobs = { change: vi.fn(), commit: vi.fn() };
        const mixer = {
            edits,
            knobs,
            meters: { registerKnob: vi.fn(), unregisterKnob: vi.fn() },
        } as unknown as MixerController;
        const knob = mount(
            createElement(Knob, {
                className: '',
                ghost: undefined,
                id: 'pan',
                label: 'bass',
                locked: false,
                mixer,
                name: 'Pan',
                range: { max: 5, min: -5, origin: 0 },
                resetValue: 0,
                step: 0.1,
                title: 'pan',
                trackKey: 'bass',
                value: 0,
            }),
        ).querySelector<HTMLElement>('.vu-knob')!;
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

        act(() => setSessionSnapshot(PEER_HOLDS_PAN));
        expect(knob.title).toBe('Pan — being controlled by Ada');
        pointer('pointerup', 90);
        expect(edits.cancelDrag).toHaveBeenCalledWith('bass', 'pan');
        expect(knobs.commit).not.toHaveBeenCalled();
    },
);
