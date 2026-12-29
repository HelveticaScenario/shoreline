/** The strip of one video track in the video mixer, and the gestures on it. */
import { act, createElement } from 'react';
import { afterEach, vi } from 'vitest';
import { mixerControlLockId } from '../../../shared/controlLockIds';
import { PEER_PALETTE } from '../../../shared/palette';
import type { SessionSnapshot } from '../../../shared/sessionTypes';
import {
    videoMain,
    videoTrack,
} from '../../../shared/video/__tests__/stripState';
import type { VideoStripDef } from '../../../shared/video/videoMix';
import { mount } from '../../__tests__/mount';
import { mixerOn } from '../../mixer/__tests__/mixerHarness';
import type { MixerController } from '../../mixer/MixerController';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../session/sessionBridge';
import { VideoMixerPanel } from '../VideoMixerPanel';
import './onScreen';

/** The code of the track that {@link open} shows. */
export const SOURCE = 'back: $v.osc(9)\n';

const ALONE = getSessionBridgeState().snapshot;
const BUFFER = 'song.sl';

afterEach(() => act(() => setSessionSnapshot(ALONE)));

/** Opens the video mixer on the track `back` and Main. */
export function open(
    source = SOURCE,
    strip: Partial<VideoStripDef> = {},
    main = videoMain(1),
) {
    const harness = mixerOn(
        source,
        [],
        [
            videoTrack('back', {
                sourceLocation: { column: 1, line: 1, offset: 0 },
                ...strip,
            }),
            main,
        ],
    );
    const container = mount(
        createElement(VideoMixerPanel, {
            mixer: harness.mixer,
            onHistory: vi.fn(),
            onJump: vi.fn(),
        }),
    );
    const slider = (name: string, control = 'Opacity') =>
        container.querySelector<HTMLElement>(
            `[role="slider"][aria-label="${name}: ${control}"]`,
        )!;
    return {
        ...harness,
        container,
        /** Where the marks of fader `name` stand: its ghost, then its thumb. */
        marks: (name: string) =>
            [
                ...slider(name).querySelectorAll<HTMLElement>(
                    '.opacity-fader-thumb',
                ),
            ].map((mark) => getComputedStyle(mark).getPropertyValue('--level')),
        menu: () =>
            container.querySelector<HTMLElement>(
                '[role="combobox"][aria-label="back: Blend"]',
            )!,
        slider,
    };
}

export const pointer = (
    target: HTMLElement,
    type: string,
    clientY: number,
    init: MouseEventInit = {},
) =>
    act(
        () =>
            void target.dispatchEvent(
                new MouseEvent(type, {
                    bubbles: true,
                    cancelable: true,
                    clientY,
                    ...init,
                }),
            ),
    );

export const key = (
    target: HTMLElement,
    type: 'keydown' | 'keyup',
    name: string,
) =>
    act(
        () =>
            void target.dispatchEvent(
                new KeyboardEvent(type, { bubbles: true, key: name }),
            ),
    );

/** Has a peer named Ada move `control` of `back`. */
export function holdByPeer(mixer: MixerController, control: string): void {
    vi.spyOn(mixer.edits, 'getSessionBufferPath').mockReturnValue(BUFFER);
    act(() =>
        setSessionSnapshot({
            ...ALONE,
            controlLocks: {
                [BUFFER]: {
                    [mixerControlLockId('back', control)]: { peerId: 'ada' },
                },
            },
            peers: [{ color: PEER_PALETTE[0], id: 'ada', name: 'Ada' }],
            selfId: 'me',
            status: 'connected',
        } as unknown as SessionSnapshot),
    );
}
