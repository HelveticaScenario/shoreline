import type { DeviceMidiMessage } from '@modular/core';
import type { SessionPeer } from '../../shared/sessionTypes';
import { MidiIntake, MidiOutbox, sendableMidi } from './midiFlow';
import type { SessionChannels } from './protocol';
import type { SessionHostBridge } from './sessionTypesInternal';

/** Sends the host what this guest plays, and plays what the host passes on. */
export class GuestMidi {
    private readonly intake = new MidiIntake();
    private outbox: MidiOutbox | null = null;
    private others: ReadonlySet<string> = new Set();

    constructor(private readonly bridge: SessionHostBridge) {}

    send(
        channels: SessionChannels,
        selfId: string,
        messages: readonly DeviceMidiMessage[],
    ): void {
        const batch = sendableMidi(messages);
        if (batch.length > 0) {
            this.outbox ??= new MidiOutbox(channels);
            this.outbox.send(selfId, batch);
        }
    }

    onPeerMidi(peerId: string, messages: readonly DeviceMidiMessage[]): void {
        if (!this.others.has(peerId)) {
            return;
        }
        const accepted = this.intake.accept(peerId, messages);
        if (accepted.length > 0) {
            this.bridge.playPeerMidi?.(peerId, accepted);
        }
    }

    /** Takes the list of who is here, letting go of what anyone gone holds. */
    setPeers(peers: readonly SessionPeer[], selfId: string): void {
        const others = new Set(
            peers.map(({ id }) => id).filter((id) => id !== selfId),
        );
        for (const id of this.others) {
            if (!others.has(id)) {
                this.intake.forget(id);
                this.bridge.releasePeerMidi?.(id);
            }
        }
        this.others = others;
    }

    dispose(): void {
        this.outbox?.dispose();
        this.others = new Set();
        this.bridge.releasePeerMidi?.();
    }
}
