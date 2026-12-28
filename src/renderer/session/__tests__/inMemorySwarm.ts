import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import type { Duplex } from 'node:stream';

interface Socket extends Duplex {
    readonly rawStream: Duplex;
}

const SecretStream = createRequire(import.meta.url)(
    '@hyperswarm/secret-stream',
) as new (isInitiator: boolean) => Socket;

/**
 * Carries `from`'s bytes into `to`. Either end closing ends the other cleanly,
 * as a remote hang-up does.
 */
function forward(from: Duplex, to: Duplex): void {
    from.on('data', (chunk: Buffer) => {
        if (!to.destroyed) {
            to.write(chunk);
        }
    });
    from.on('close', () => {
        if (!to.destroyed) {
            to.end();
        }
    });
}

const servers = new Map<string, InMemorySwarm>();

function topicKey(topic: Uint8Array): string {
    return Buffer.from(topic).toString('hex');
}

/**
 * A stand-in for `Hyperswarm` that connects peers in this process: a client
 * joining a topic gets an encrypted socket pair to the swarm serving it, with
 * no DHT or network.
 */
export class InMemorySwarm extends EventEmitter {
    readonly peers = new Map<string, unknown>();
    private readonly topics = new Set<string>();
    private readonly sockets = new Set<Socket>();

    join(
        topic: Uint8Array,
        { server }: { client?: boolean; server?: boolean } = {},
    ): { flushed: () => Promise<boolean>; refresh: () => Promise<boolean> } {
        const key = topicKey(topic);
        if (server) {
            servers.set(key, this);
            this.topics.add(key);
        } else {
            const host = servers.get(key);
            if (host) {
                queueMicrotask(() => this.connect(host));
            }
        }
        return { flushed: async () => true, refresh: async () => true };
    }

    async flush(): Promise<void> {}

    async destroy(): Promise<void> {
        for (const key of this.topics) {
            if (servers.get(key) === this) {
                servers.delete(key);
            }
        }
        this.topics.clear();
        for (const socket of this.sockets) {
            socket.destroy();
        }
        this.sockets.clear();
    }

    private connect(host: InMemorySwarm): void {
        const client = new SecretStream(true);
        const server = new SecretStream(false);
        forward(client.rawStream, server.rawStream);
        forward(server.rawStream, client.rawStream);
        this.sockets.add(client);
        host.sockets.add(server);
        host.emit('connection', server, {});
        this.emit('connection', client, {});
    }
}
