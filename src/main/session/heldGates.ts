import type { SessionControlApplyEvent } from '../../shared/sessionTypes';

type GateEvent = Extract<SessionControlApplyEvent, { kind: 'button' }>;

/**
 * The momentary buttons each peer holds down, so that they are let go of when
 * that peer leaves the session, or a guest loses the host it hears them from.
 */
export class HeldGates {
    private readonly byPeer = new Map<string, Map<string, GateEvent>>();

    /** Note `event` from `peerId` when it presses or releases a momentary button. */
    note(event: SessionControlApplyEvent, peerId: string): void {
        if (event.kind !== 'button' || event.mode !== 'gate') {
            return;
        }
        const key = JSON.stringify([
            event.bufferPath,
            ...event.group,
            event.label,
        ]);
        let held = this.byPeer.get(peerId);
        if (event.pressed) {
            if (!held) {
                held = new Map();
                this.byPeer.set(peerId, held);
            }
            held.set(key, event);
        } else if (held?.delete(key) && held.size === 0) {
            this.byPeer.delete(peerId);
        }
    }

    /** The releases of every button `peerId` holds down, which it no longer holds. */
    releaseAll(peerId: string): GateEvent[] {
        const held = this.byPeer.get(peerId);
        this.byPeer.delete(peerId);
        return held
            ? [...held.values()].map((event) => ({ ...event, pressed: false }))
            : [];
    }
}
