import type { DeviceMidiMessage } from '@modular/core';
import type { ConnectedGuest } from './hostPeers';
import { MidiIntake } from './midiFlow';
import type { SessionHostBridge } from './sessionTypesInternal';

/**
 * Passes everyone's MIDI on: what the host plays goes to every guest, and what
 * a guest plays goes to the host's engine and every other guest.
 */
export class HostMidi {
    private readonly intake = new MidiIntake();

    constructor(
        private readonly bridge: SessionHostBridge,
        private readonly guests: ReadonlyMap<string, ConnectedGuest>,
    ) {}

    /** Sends every guest except the player what `peerId` plays. */
    send(peerId: string, messages: readonly DeviceMidiMessage[]): void {
        for (const [id, guest] of this.guests) {
            if (id !== peerId) {
                guest.midiOutbox.send(peerId, messages);
            }
        }
    }

    onGuestMidi(peerId: string, messages: readonly DeviceMidiMessage[]): void {
        const accepted = this.intake.accept(peerId, messages);
        if (accepted.length > 0) {
            this.bridge.playPeerMidi(peerId, accepted);
            this.send(peerId, accepted);
        }
    }

    /**
     * Lets go of what a leaving guest holds here. The other guests do the same
     * when the guest is gone from the list of peers.
     */
    onGuestLeft(peerId: string): void {
        this.intake.forget(peerId);
        this.bridge.releasePeerMidi(peerId);
    }

    dispose(): void {
        this.bridge.releasePeerMidi();
    }
}
