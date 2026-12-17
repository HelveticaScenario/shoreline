declare module 'hyperswarm' {
    import type { EventEmitter } from 'node:events';
    import type { Duplex } from 'node:stream';

    export interface HyperswarmBootstrapNode {
        host: string;
        port: number;
    }

    export interface HyperswarmOptions {
        bootstrap?: HyperswarmBootstrapNode[];
    }

    export interface HyperswarmDiscovery {
        flushed(): Promise<void>;
        destroy(): Promise<void>;
    }

    export interface HyperswarmJoinOptions {
        client?: boolean;
        server?: boolean;
    }

    export default class Hyperswarm extends EventEmitter {
        constructor(options?: HyperswarmOptions);
        join(
            topic: Buffer,
            options?: HyperswarmJoinOptions,
        ): HyperswarmDiscovery;
        flush(): Promise<void>;
        destroy(): Promise<void>;
        on(event: 'connection', listener: (socket: Duplex) => void): this;
        on(
            event: string | symbol,
            listener: (...args: unknown[]) => void,
        ): this;
    }
}

declare module 'protomux' {
    import type { Duplex } from 'node:stream';
    import type { Encoder } from 'compact-encoding';

    export interface ProtomuxMessageOptions<T = unknown> {
        encoding?: Encoder<T>;
        onmessage?: (
            message: T,
            channel: ProtomuxChannel,
        ) => void | Promise<void>;
        autoBatch?: boolean;
    }

    export interface ProtomuxMessage<T = unknown> {
        readonly type: number;
        readonly encoding: Encoder<T>;
        send(data: T): boolean;
    }

    export interface ProtomuxChannelOptions {
        protocol: string;
        id?: Buffer | null;
        unique?: boolean;
        onopen?: (
            handshake: unknown,
            channel: ProtomuxChannel,
        ) => void | Promise<void>;
        onclose?: (
            isRemote: boolean,
            channel: ProtomuxChannel,
        ) => void | Promise<void>;
        ondestroy?: (channel: ProtomuxChannel) => void | Promise<void>;
        ondrain?: (channel: ProtomuxChannel) => void;
    }

    export interface ProtomuxChannel {
        readonly protocol: string;
        readonly opened: boolean;
        readonly closed: boolean;
        readonly destroyed: boolean;
        readonly drained: boolean;
        ondrain: ((channel: ProtomuxChannel) => void) | null;
        open(handshake?: unknown): void;
        close(): void;
        cork(): void;
        uncork(): void;
        fullyOpened(): Promise<boolean>;
        fullyClosed(): Promise<void>;
        addMessage<T = unknown>(
            opts: ProtomuxMessageOptions<T>,
        ): ProtomuxMessage<T>;
    }

    export default class Protomux {
        readonly stream: Duplex;
        readonly drained: boolean;
        constructor(stream: Duplex);
        static from(stream: Duplex | Protomux): Protomux;
        createChannel(opts: ProtomuxChannelOptions): ProtomuxChannel | null;
        cork(): void;
        uncork(): void;
        destroy(err?: Error): void;
    }
}
