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
/** The clients to connect, by the topic they joined. */
const clients = new Map<InMemorySwarm, string>();
let isOffline = false;

/** Ends every connection, and makes no other until `goOnline`. */
export function goOffline(): void {
    isOffline = true;
    for (const client of clients.keys()) {
        client.drop();
    }
}

/** Connects every client to the host that serves its topic. */
export function goOnline(): void {
    isOffline = false;
    for (const [client, key] of clients) {
        client.connectTo(key);
    }
}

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
    ): { flushed: () => Promise<void>; refresh: () => Promise<boolean> } {
        const key = topicKey(topic);
        if (server) {
            servers.set(key, this);
            this.topics.add(key);
        } else {
            clients.set(this, key);
            queueMicrotask(() => this.connectTo(key));
        }
        return { flushed: async () => {}, refresh: async () => true };
    }

    async flush(): Promise<void> {}

    async destroy(): Promise<void> {
        for (const key of this.topics) {
            if (servers.get(key) === this) {
                servers.delete(key);
            }
        }
        this.topics.clear();
        clients.delete(this);
        this.drop();
    }

    drop(): void {
        for (const socket of this.sockets) {
            socket.destroy();
        }
        this.sockets.clear();
    }

    connectTo(key: string): void {
        const host = servers.get(key);
        if (host && !isOffline) {
            this.connect(host);
        }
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
