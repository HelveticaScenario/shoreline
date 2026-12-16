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
