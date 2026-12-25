import { EventEmitter } from 'node:events';
import type { MainToLspMessage, LspToMainMessage } from '../../../lsp/protocol';
import type { TypeCheckerState } from '../../../shared/languageTooling';

/** Every process forked since {@link resetFakeElectron}, oldest first. */
export const forked: FakeChild[] = [];

/** A stand-in for a `utilityProcess` running `shoreline-lsp`. */
export class FakeChild extends EventEmitter {
    readonly posted: MainToLspMessage[] = [];
    readonly stdout = new EventEmitter();
    readonly stderr = new EventEmitter();
    /** Whether the server answers its pings. */
    answersPings = true;
    killed = false;

    constructor(readonly pid: number) {
        super();
    }

    postMessage(msg: MainToLspMessage, ports: unknown[] = []): void {
        this.posted.push(msg);
        if (msg.type === 'portHandoff' && ports.length !== 1) {
            throw new Error('a port handoff carries one port');
        }
        if (msg.type === 'ping' && this.answersPings) {
            this.send({ id: msg.id, type: 'pong' });
        }
    }

    kill(): boolean {
        this.killed = true;
        return true;
    }

    send(msg: LspToMainMessage): void {
        this.emit('message', msg);
    }

    ready(sessionDir = '/nowhere/unused'): void {
        this.send({ sessionDir, type: 'ready' });
    }

    typeChecker(
        state: TypeCheckerState,
        pid: number | null = null,
        message?: string,
    ): void {
        this.send({ message, pid, state, type: 'typeChecker' });
    }

    /** Starts the server and its type checker. */
    start(): void {
        this.ready();
        this.typeChecker('ready', 4242);
    }

    crash(): void {
        this.emit('exit', 1);
    }

    of<T extends MainToLspMessage['type']>(
        type: T,
    ): Extract<MainToLspMessage, { type: T }>[] {
        return this.posted.filter(
            (msg): msg is Extract<MainToLspMessage, { type: T }> =>
                msg.type === type,
        );
    }
}

export function resetFakeElectron(): void {
    forked.length = 0;
}

/** The `electron` module's parts the supervisor uses. */
export const fakeElectron = {
    MessageChannelMain: class {
        port1 = {};
        port2 = {};
    },
    utilityProcess: {
        fork: () => {
            const child = new FakeChild(1000 + forked.length);
            forked.push(child);
            return child;
        },
    },
};

/** A window's contents that records the ids of the ports it was sent. */
export class FakeSender {
    readonly portIds: string[] = [];
    destroyed = false;

    isDestroyed(): boolean {
        return this.destroyed;
    }

    postMessage(_channel: string, { id }: { id: string }): void {
        this.portIds.push(id);
    }
}
