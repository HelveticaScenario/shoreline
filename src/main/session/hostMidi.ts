import type { DeviceMidiMessage } from '@modular/core';
import type { ConnectedGuest } from './hostPeers';
import { MidiIntake, MidiOutbox, sendableMidi } from './midiFlow';
import type { SessionHostBridge } from './sessionTypesInternal';

export interface HostMidiDeps {
    bridge: SessionHostBridge;
    getGuests: () => ReadonlyMap<string, ConnectedGuest>;
}

/**
 * Passes everyone's MIDI on: what the host plays goes to every guest, and what
 * a guest plays goes to the host's engine and every other guest.
 */
export class HostMidi {
    private readonly intake = new MidiIntake();
    private readonly outboxes = new Map<string, MidiOutbox>();

    constructor(private readonly deps: HostMidiDeps) {}

    /** Sends every guest except the player what `peerId` plays. */
    send(peerId: string, messages: readonly DeviceMidiMessage[]): void {
        const batch = sendableMidi(messages);
        if (batch.length === 0) {
            return;
        }
        for (const [id, guest] of this.deps.getGuests()) {
            if (id === peerId) {
                continue;
            }
            let outbox = this.outboxes.get(id);
            if (!outbox) {
                outbox = new MidiOutbox(guest.channels);
                this.outboxes.set(id, outbox);
            }
            outbox.send(peerId, batch);
        }
    }

    onGuestMidi(peerId: string, messages: readonly DeviceMidiMessage[]): void {
        const accepted = this.intake.accept(peerId, messages);
        if (accepted.length > 0) {
            this.deps.bridge.playPeerMidi?.(peerId, accepted);
            this.send(peerId, accepted);
        }
    }

    /**
     * Lets go of what a leaving guest holds here. The other guests do the same
     * when the guest is gone from the list of peers.
     */
    onGuestLeft(peerId: string): void {
        this.outboxes.get(peerId)?.dispose();
        this.outboxes.delete(peerId);
        for (const outbox of this.outboxes.values()) {
            outbox.forget(peerId);
        }
        this.intake.forget(peerId);
        this.deps.bridge.releasePeerMidi?.(peerId);
    }

    dispose(): void {
        for (const outbox of this.outboxes.values()) {
            outbox.dispose();
        }
        this.outboxes.clear();
        this.deps.bridge.releasePeerMidi?.();
    }
}
