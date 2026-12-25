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
        refresh(): Promise<boolean | undefined>;
        destroy(): Promise<void>;
    }

    export interface HyperswarmJoinOptions {
        client?: boolean;
        server?: boolean;
    }

    /** An encrypted connection to a peer. */
    export interface HyperswarmSocket extends Duplex {
        /**
         * Settles once everything written so far has arrived, or to false if
         * the connection closes first.
         */
        flush(): Promise<boolean>;
    }

    export default class Hyperswarm extends EventEmitter {
        /** Every peer found or connected, by hex public key. */
        readonly peers: ReadonlyMap<string, unknown>;
        constructor(options?: HyperswarmOptions);
        join(
            topic: Buffer,
            options?: HyperswarmJoinOptions,
        ): HyperswarmDiscovery;
        flush(): Promise<void>;
        destroy(): Promise<void>;
        on(
            event: 'connection',
            listener: (socket: HyperswarmSocket) => void,
        ): this;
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

declare module 'protomux-rpc' {
    import type { EventEmitter } from 'node:events';
    import type { Duplex } from 'node:stream';
    import type { Encoder } from 'compact-encoding';
    import type Protomux from 'protomux';

    export interface ProtomuxRPCOptions<T = unknown> {
        id?: Buffer;
        protocol?: string;
        valueEncoding?: Encoder<T>;
        handshake?: unknown;
        handshakeEncoding?: Encoder;
    }

    export interface ProtomuxRPCRequestOptions<Req = unknown, Res = unknown> {
        valueEncoding?: Encoder;
        requestEncoding?: Encoder<Req>;
        responseEncoding?: Encoder<Res>;
        timeout?: number;
    }

    export default class ProtomuxRPC extends EventEmitter {
        readonly opened: boolean;
        readonly closed: boolean;
        readonly mux: Protomux;
        readonly stream: Duplex;
        constructor(stream: Duplex | Protomux, options?: ProtomuxRPCOptions);
        respond<Req = unknown, Res = unknown>(
            method: string,
            handler: (req: Req) => Res | Promise<Res>,
        ): this;
        respond<Req = unknown, Res = unknown>(
            method: string,
            options: ProtomuxRPCRequestOptions<Req, Res>,
            handler: (req: Req) => Res | Promise<Res>,
        ): this;
        unrespond(method: string): this;
        request<Req = unknown, Res = unknown>(
            method: string,
            value?: Req,
            options?: ProtomuxRPCRequestOptions<Req, Res>,
        ): Promise<Res>;
        event<Req = unknown>(
            method: string,
            value?: Req,
            options?: ProtomuxRPCRequestOptions<Req>,
        ): void;
        end(): Promise<void>;
        destroy(err?: Error): void;
    }
}
