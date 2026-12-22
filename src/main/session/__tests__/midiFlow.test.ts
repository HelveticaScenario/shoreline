import type { DeviceMidiMessage } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiIntake, MidiOutbox } from '../midiFlow';
import type { SessionChannels } from '../protocol';
import { ControlMessageSchema, type ControlMessage } from '../protocolSchemas';

const midi = (...data: number[]): DeviceMidiMessage => ({
    data,
    device: 'Launchkey',
});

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
        ['a parameter number', [0xb0, 101, 0]],
        ['all notes off', [0xb0, 123, 0]],
    ])('never holds back %s', (_what, data) => {
        const { outbox, sent } = link(false);
        outbox.send('a', [midi(...data)]);
        expect(sent()).toEqual([[data]]);
    });

    it('keeps movements of different people apart, and drops those of one who left', () => {
        const { outbox, senders, sent } = link(false);
        for (const id of ['a', 'b', 'c']) {
            outbox.send(id, [midi(0xb0, 1, 10)]);
        }
        outbox.forget('b');
        vi.advanceTimersByTime(30);
        expect(senders()).toEqual(['a', 'c']);
        expect(sent()).toHaveLength(2);
    });
});

describe('MidiIntake', () => {
    it('limits how much a peer sends, but lets it let go', () => {
        const intake = new MidiIntake();
        const flood = Array.from({ length: 20_000 }, () => midi(0xb0, 1, 1));
        const accepted = intake.accept('a', flood).length;
        expect(accepted).toBeLessThan(flood.length);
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
