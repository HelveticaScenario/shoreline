import type { Duplex } from 'node:stream';

/**
 * The public key that the other end of a connection has proved it holds, which
 * its swarm keeps for as long as it runs. Null for a socket with no such proof.
 */
export function peerKeyOf(socket: Duplex): string | null {
    const { remotePublicKey } = socket as {
        remotePublicKey?: Uint8Array | null;
    };
    return remotePublicKey
        ? Buffer.from(remotePublicKey).toString('hex')
        : null;
}
