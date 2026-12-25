import type { DeviceMidiMessage } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuestMidi } from '../guestMidi';
import { HostMidi } from '../hostMidi';
import type { ConnectedGuest } from '../hostPeers';
import { handleGuestControlMessage, type HostRpcTarget } from '../hostRpc';
import { MidiIntake, MidiOutbox } from '../midiFlow';
import type { SessionChannels } from '../protocol';
import { ControlMessageSchema, type ControlMessage } from '../protocolSchemas';
import type { SessionHostBridge } from '../sessionTypesInternal';
import { makeBridge } from './sessionPeerDocs';

const midi = (...data: number[]): DeviceMidiMessage => ({
    data,
    device: 'Launchkey',
});

/** More than anyone can play in one go. */
const FLOOD = Array.from({ length: 20_000 }, (_, i) =>
    midi(0xb0, 1 + (i % 32), i % 128),
);

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

function link(drained: boolean) {
    const sent: Array<Extract<ControlMessage, { type: 'midi' }>> = [];
    const controlChannel = { drained };
    const outbox = new MidiOutbox({
        controlChannel,
        sendControl: (msg: ControlMessage) => {
            if (msg.type === 'midi') {
                sent.push(msg);
            }
            return true;
        },
    } as unknown as SessionChannels);
    return {
        controlChannel,
        outbox,
        sent: () => sent.map(({ messages }) => messages.map((m) => m.data)),
        senders: () => sent.map(({ peerId }) => peerId),
    };
}

describe('MidiOutbox', () => {
    it('sends everything at once on a clear link', () => {
        const { outbox, sent } = link(true);
        outbox.send('a', [midi(0xb0, 1, 10), midi(0xb0, 1, 20)]);
        expect(sent()).toEqual([
            [
                [0xb0, 1, 10],
                [0xb0, 1, 20],
            ],
        ]);
    });

    it('sends only the latest of each movement while the link is backed up', () => {
        const { outbox, sent } = link(false);
        outbox.send('a', [midi(0xb0, 1, 10), midi(0xe0, 0, 50)]);
        outbox.send('a', [midi(0xb0, 1, 20), midi(0xb0, 74, 5)]);
        expect(sent()).toEqual([]);
        vi.advanceTimersByTime(30);
        expect(sent()).toEqual([
            [
                [0xe0, 0, 50],
                [0xb0, 1, 20],
                [0xb0, 74, 5],
            ],
        ]);
    });

    it('sends a note at once, behind the movements that came before it', () => {
        const { outbox, sent } = link(false);
        outbox.send('a', [midi(0xe0, 0, 10)]);
        outbox.send('a', [midi(0xe0, 0, 20)]);
        outbox.send('a', [midi(0x90, 60, 100), midi(0xe0, 0, 30)]);
        expect(sent()).toEqual([
            [[0xe0, 0, 20]],
            [
                [0x90, 60, 100],
                [0xe0, 0, 30],
            ],
        ]);
    });

    it.each([
        ['the sustain pedal', [0xb0, 64, 127]],
        ['another pedal', [0xb0, 66, 127]],
        ['a parameter number', [0xb0, 101, 0]],
        ['a coarse data entry', [0xb0, 6, 2]],
        ['a fine data entry', [0xb0, 38, 2]],
        ['all notes off', [0xb0, 123, 0]],
    ])('never holds back %s', (_what, data) => {
        const { outbox, sent } = link(false);
        outbox.send('a', [midi(...data)]);
        expect(sent()).toEqual([[data]]);
    });

    it('keeps apart the controls of different devices and keys', () => {
        const { outbox, sent } = link(false);
        outbox.send('a', [
            midi(0xb0, 1, 10),
            { ...midi(0xb0, 1, 20), device: 'Keystep' },
            midi(0xa0, 60, 30),
            midi(0xa0, 61, 40),
        ]);
        expect(sent()).toEqual([]);
        vi.advanceTimersByTime(30);
        expect(sent()).toEqual([
            [
                [0xb0, 1, 10],
                [0xb0, 1, 20],
                [0xa0, 60, 30],
                [0xa0, 61, 40],
            ],
        ]);
    });

    it('keeps sending a movement that goes on while the link is backed up', () => {
        const { outbox, sent } = link(false);
        for (let ms = 0; ms < 500; ms += 5) {
            outbox.send('a', [midi(0xe0, 0, ms % 128)]);
            vi.advanceTimersByTime(5);
        }
        expect(sent().length).toBeGreaterThan(10);
    });

    it('keeps the order in which different people moved the same control', () => {
        const { outbox, senders, sent } = link(false);
        outbox.send('a', [midi(0xb0, 74, 5)]);
        outbox.send('b', [midi(0xb0, 1, 10)]);
        outbox.send('a', [midi(0xb0, 1, 50)]);
        vi.advanceTimersByTime(30);
        expect(senders()).toEqual(['a', 'b', 'a']);
        expect(sent()).toEqual([
            [[0xb0, 74, 5]],
            [[0xb0, 1, 10]],
            [[0xb0, 1, 50]],
        ]);
    });
});

describe('HostMidi', () => {
    it('passes on only as much as it plays of what a guest brings', () => {
        const playPeerMidi = vi.fn<SessionHostBridge['playPeerMidi']>();
        const { outbox, sent } = link(true);
        const listener = { midiOutbox: outbox } as ConnectedGuest;
        const host = new HostMidi(
            makeBridge({ playPeerMidi }),
            new Map([['b', listener]]),
        );
        host.onGuestMidi('a', FLOOD);
        const [[, played]] = playPeerMidi.mock.calls;
        expect(played.length).toBeLessThan(FLOOD.length);
        expect(sent().flat()).toEqual(played.map(({ data }) => data));
    });

    it('takes a message as played by whoever sent it', () => {
        const onGuestMidi = vi.fn();
        const target = {
            onGuestMidi,
            peerRegistry: { guests: new Map([['a', {}]]) },
        } as unknown as HostRpcTarget;
        const messages = [midi(0x90, 60, 100)];
        handleGuestControlMessage(target, 'a', {
            messages,
            peerId: 'b',
            type: 'midi',
        });
        expect(onGuestMidi.mock.calls).toEqual([['a', messages]]);
    });
});

describe('GuestMidi', () => {
    const peer = (id: string) => ({
        color: '#000000',
        id,
        name: id,
        role: 'guest' as const,
    });

    it('limits what each of the others brings', () => {
        const playPeerMidi = vi.fn<SessionHostBridge['playPeerMidi']>();
        const guest = new GuestMidi(makeBridge({ playPeerMidi }));
        guest.setPeers([peer('self'), peer('a')], 'self');
        guest.onPeerMidi('a', FLOOD);
        const [[, played]] = playPeerMidi.mock.calls;
        expect(played.length).toBeLessThan(FLOOD.length);
    });

    it('plays only for others who are here', () => {
        const playPeerMidi = vi.fn();
        const guest = new GuestMidi(makeBridge({ playPeerMidi }));
        guest.setPeers([peer('self'), peer('a'), peer('b')], 'self');
        guest.setPeers([peer('self'), peer('a')], 'self');
        for (const id of ['self', 'a', 'b', 'stranger']) {
            guest.onPeerMidi(id, [midi(0x90, 60, 100)]);
        }
        expect(playPeerMidi.mock.calls).toEqual([['a', [midi(0x90, 60, 100)]]]);
    });
});

describe('MidiIntake', () => {
    it('limits how much a peer sends, but lets it let go', () => {
        const intake = new MidiIntake();
        const accepted = intake.accept('a', FLOOD).length;
        expect(accepted).toBeLessThan(FLOOD.length);
        expect(
            intake.accept('a', [
                midi(0x90, 60, 100),
                midi(0x80, 60, 0),
                midi(0x90, 60, 0),
                midi(0xb0, 64, 0),
                midi(),
            ]),
        ).toEqual([
            midi(0x80, 60, 0),
            midi(0x90, 60, 0),
            midi(0xb0, 64, 0),
            midi(),
        ]);
        // Another peer has its own allowance.
        expect(intake.accept('b', [midi(0x90, 60, 100)])).toHaveLength(1);
        vi.advanceTimersByTime(1000);
        expect(intake.accept('a', [midi(0x90, 60, 100)])).toHaveLength(1);
    });

    it('lets someone play several busy controllers at once', () => {
        const busy = FLOOD.slice(0, 4000).map((message, i) => ({
            ...message,
            device: `device ${i % 8}`,
        }));
        expect(new MidiIntake().accept('a', busy)).toEqual(busy);
    });

    it('limits how many devices a peer plays', () => {
        const intake = new MidiIntake();
        const devices = Array.from({ length: 100 }, (_, i) => ({
            data: [0x90, 60, 100],
            device: `device ${i}`,
        }));
        const accepted = intake.accept('a', devices);
        expect(accepted.length).toBeLessThan(devices.length);
        expect(intake.accept('a', devices)).toEqual(accepted);
    });
});

describe('the MIDI message schema', () => {
    const valid = (messages: unknown) =>
        ControlMessageSchema.safeParse({ messages, peerId: 'a', type: 'midi' })
            .success;

    it('takes well-formed channel-voice messages', () => {
        expect(valid([midi(0x90, 60, 100), midi(0xd3, 9)])).toBe(true);
    });

    it('takes a device that closed', () => {
        expect(valid([midi()])).toBe(true);
    });

    it.each([
        ['no messages', []],
        ['too many messages', Array(257).fill(midi(0x90, 60, 100))],
        ['no status byte', [midi(60, 100)]],
        ['a system message', [midi(0xf0, 1, 2)]],
        ['a data byte past 127', [midi(0x90, 60, 128)]],
        ['a fraction', [midi(0x90, 60.5, 1)]],
        ['a missing data byte', [midi(0x90, 60)]],
        ['too many bytes', [midi(0x90, 60, 100, 1)]],
        ['no device name', [{ data: [0x90, 60, 1], device: '' }]],
        [
            'a long device name',
            [{ data: [0x90, 60, 1], device: 'x'.repeat(257) }],
        ],
    ])('refuses %s', (_what, messages) => {
        expect(valid(messages)).toBe(false);
    });
});
