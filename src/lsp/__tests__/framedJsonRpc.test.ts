import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { FramedJsonRpc, type FrameHandlers } from '../framedJsonRpc';

let logged: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logged = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    vi.restoreAllMocks();
});

function frame(body: string): string {
    return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

const REQUEST = frame('{"jsonrpc":"2.0","id":1,"method":"m"}');
const NOTIFICATION = frame('{"jsonrpc":"2.0","method":"n"}');

function connect(handlers: FrameHandlers) {
    const input = new PassThrough();
    return {
        input,
        rpc: new FramedJsonRpc(input, new PassThrough(), handlers),
    };
}

const ignore: FrameHandlers = { onMessage() {} };

test('writing to a process that has just died throws nothing', async () => {
    const failure = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    const dead = new Writable({
        write: (_chunk, _encoding, done) => done(failure),
    });
    const rpc = new FramedJsonRpc(new PassThrough(), dead, ignore);
    const closed = new Promise((resolve) => {
        dead.on('close', resolve);
    });
    rpc.send({ jsonrpc: '2.0', method: 'initialized' });
    await closed;
    expect(dead.errored).toBe(failure);
    rpc.send({ jsonrpc: '2.0', method: 'initialized' });
});

test('a failed read throws nothing', async () => {
    const { input } = connect(ignore);
    const closed = new Promise((resolve) => {
        input.on('close', resolve);
    });
    input.destroy(new Error('read ECONNRESET'));
    await closed;
});

test('frames are read however the stream splits them', async () => {
    const methods: unknown[] = [];
    const { input } = connect({
        onMessage: ({ method }) => methods.push(method),
    });
    for (const byte of Buffer.from(REQUEST + NOTIFICATION)) {
        input.write(Buffer.from([byte]));
    }
    input.write(NOTIFICATION + REQUEST);
    await vi.waitFor(() => expect(methods).toEqual(['m', 'n', 'n', 'm']));
});

test('a message with text beyond ASCII arrives whole, and so does the next', async () => {
    const received: unknown[] = [];
    const { input } = connect({
        onMessage: (message) => received.push(message),
    });
    const sender = new FramedJsonRpc(new PassThrough(), input, ignore);
    const sent = [
        { jsonrpc: '2.0', method: 'n', params: { text: 'é 😀\u2028' } },
        { jsonrpc: '2.0', method: 'm' },
    ] as const;
    for (const message of sent) {
        sender.send(message);
    }
    await vi.waitFor(() => expect(received).toEqual(sent));
});

test.each(['{"id":1,"method":"m"}', 'null', '1', '[]'])(
    'a frame that holds %s breaks nothing, whatever its handler does',
    async (body) => {
        const received: unknown[] = [];
        const onBroken = vi.fn();
        const { input } = connect({
            onBroken,
            onMessage(message) {
                received.push(message);
                throw new Error('a bug');
            },
        });
        input.write(frame(body) + NOTIFICATION);
        await vi.waitFor(() =>
            expect(received).toEqual([
                JSON.parse(body),
                { jsonrpc: '2.0', method: 'n' },
            ]),
        );
        expect(logged).toHaveBeenCalledTimes(2);
        expect(onBroken).not.toHaveBeenCalled();
    },
);

test.each([
    ['is not JSON', frame('{')],
    ['has no length', 'Content-Type: x\r\n\r\n'],
    ['is plain text', 'panic: something\n'],
    ['follows plain text', `panic\n${REQUEST}`],
    ['has no end to its header', `Content-Length: ${'1'.repeat(2000)}`],
])('a frame that %s breaks the connection once', async (_name, bad) => {
    const onMessage = vi.fn();
    const onBroken = vi.fn();
    const { input } = connect({ onBroken, onMessage });
    input.write(bad + bad + REQUEST);
    input.write(bad + REQUEST);
    await vi.waitFor(() => expect(onBroken).toHaveBeenCalled());
    await new Promise(setImmediate);
    expect(onBroken).toHaveBeenCalledTimes(1);
    expect(onMessage).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalledTimes(1);
});
