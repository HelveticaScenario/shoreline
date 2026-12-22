import type { DeviceMidiMessage } from '@modular/core';
import type { SessionChannels } from './protocol';
import {
    MAX_MIDI_BATCH,
    MAX_MIDI_DEVICE_NAME,
    type ControlMessage,
} from './protocolSchemas';

/**
 * How long movements collect while a link is backed up. They go out at this
 * pace even if it stays busy, as it does throughout a large download.
 */
const BACKED_UP_HOLD_MS = 30;
/** The most distinct controllers that wait on one link. */
const MAX_HELD_MOVES = 2048;
/** The most devices one peer can play. */
const MAX_DEVICES_PER_PEER = 32;
/**
 * The messages a peer can send per second, and in a burst. Several expressive
 * controllers played at once stay well below it.
 */
const PEER_MESSAGES_PER_SECOND = 8000;

/**
 * Whether a message is one step of a movement that its next message replaces:
 * a knob, bend or pressure, but not a note, a pedal, a parameter number or a
 * mode change.
 */
function isMovement([status, controller]: readonly number[]): boolean {
    switch (status & 0xf0) {
        case 0xa0:
        case 0xd0:
        case 0xe0:
            return true;
        case 0xb0:
            return !(
                controller === 6 ||
                controller === 38 ||
                (controller >= 64 && controller <= 69) ||
                (controller >= 96 && controller <= 101) ||
                controller >= 120
            );
        default:
            return false;
    }
}

/** Whether a message lets go of a note, a pedal or, once it closed, a device. */
function isRelease(data: readonly number[]): boolean {
    const [status, data1, data2] = data;
    const kind = status & 0xf0;
    return (
        data.length === 0 ||
        kind === 0x80 ||
        (kind === 0x90 && data2 === 0) ||
        (kind === 0xb0 && data1 >= 64 && data1 <= 69 && data2 < 64)
    );
}

/** What a movement moves; a later one with the same key replaces it. */
function movementKey(peerId: string, { data, device }: DeviceMidiMessage) {
    const [status, selector] = data;
    const kind = status & 0xf0;
    return JSON.stringify([
        peerId,
        device,
        status,
        kind === 0xa0 || kind === 0xb0 ? selector : 0,
    ]);
}

/** The messages whose device name fits the protocol. */
export function sendableMidi(
    messages: readonly DeviceMidiMessage[],
): DeviceMidiMessage[] {
    return messages.filter(
        ({ device }) =>
            device.length > 0 && device.length <= MAX_MIDI_DEVICE_NAME,
    );
}

/**
 * Sends MIDI down one link. Notes and pedals go at once and in order. While the
 * link is backed up, movements wait a moment and only their latest value goes;
 * a note sends everything waiting ahead of it first, so nothing changes places.
 */
export class MidiOutbox {
    private readonly held = new Map<
        string,
        { peerId: string; message: DeviceMidiMessage }
    >();
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(private readonly channels: SessionChannels) {}

    send(peerId: string, messages: readonly DeviceMidiMessage[]): void {
        const waits =
            (this.held.size > 0 || !this.channels.controlChannel.drained) &&
            messages.every(({ data }) => isMovement(data));
        if (!waits) {
            this.flush();
            this.transmit(peerId, messages);
            return;
        }
        for (const message of messages) {
            const key = movementKey(peerId, message);
            // Moves to the end, so a coarse value still precedes its fine one.
            this.held.delete(key);
            if (this.held.size < MAX_HELD_MOVES) {
                this.held.set(key, { message, peerId });
            }
        }
        this.timer ??= setTimeout(() => this.flush(), BACKED_UP_HOLD_MS);
    }

    /** Drops what waits from a peer who left. */
    forget(peerId: string): void {
        for (const [key, entry] of this.held) {
            if (entry.peerId === peerId) {
                this.held.delete(key);
            }
        }
    }

    dispose(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.held.clear();
    }

    private flush(): void {
        const bySender = new Map<string, DeviceMidiMessage[]>();
        for (const { message, peerId } of this.held.values()) {
            const batch = bySender.get(peerId);
            if (batch) {
                batch.push(message);
            } else {
                bySender.set(peerId, [message]);
            }
        }
        this.dispose();
        for (const [peerId, messages] of bySender) {
            this.transmit(peerId, messages);
        }
    }

    private transmit(
        peerId: string,
        messages: readonly DeviceMidiMessage[],
    ): void {
        for (let at = 0; at < messages.length; at += MAX_MIDI_BATCH) {
            const msg: ControlMessage = {
                messages: messages.slice(at, at + MAX_MIDI_BATCH),
                peerId,
                type: 'midi',
            };
            this.channels.sendControl(msg);
        }
    }
}

/**
 * Limits how much MIDI each peer can bring in: how many devices, and how many
 * messages a second. Letting go of a note or a pedal always gets through.
 */
export class MidiIntake {
    private readonly peers = new Map<
        string,
        { devices: Set<string>; allowance: number; at: number }
    >();

    accept(
        peerId: string,
        messages: readonly DeviceMidiMessage[],
    ): DeviceMidiMessage[] {
        const now = performance.now();
        let peer = this.peers.get(peerId);
        if (!peer) {
            peer = {
                allowance: PEER_MESSAGES_PER_SECOND,
                at: now,
                devices: new Set(),
            };
            this.peers.set(peerId, peer);
        }
        const { devices } = peer;
        let allowance = Math.min(
            PEER_MESSAGES_PER_SECOND,
            peer.allowance +
                ((now - peer.at) / 1000) * PEER_MESSAGES_PER_SECOND,
        );
        const accepted = messages.filter(({ data, device }) => {
            if (!devices.has(device)) {
                if (devices.size >= MAX_DEVICES_PER_PEER) {
                    return false;
                }
                devices.add(device);
            }
            if (allowance >= 1) {
                allowance -= 1;
                return true;
            }
            return isRelease(data);
        });
        peer.allowance = allowance;
        peer.at = now;
        return accepted;
    }

    forget(peerId: string): void {
        this.peers.delete(peerId);
    }
}
