import { expect, test, vi } from 'vitest';
import { openPortTransport } from '../portTransport';

vi.mock('vscode-languageclient', async () =>
    (await import('./fakeVscode')).loadLanguageClient(),
);

const listenTo = (port: MessagePort) => {
    const transport = openPortTransport(port);
    const messages: unknown[] = [];
    const closed = vi.fn();
    transport.transports.reader.onClose(closed);
    transport.transports.reader.listen((message) => messages.push(message));
    return { closed, messages, transport };
};

test('carries messages both ways', async () => {
    const { port1, port2 } = new MessageChannel();
    const { messages, transport } = listenTo(port1);
    const far: unknown[] = [];
    port2.onmessage = ({ data }) => far.push(data);

    port2.postMessage({ jsonrpc: '2.0', method: 'in' });
    await transport.transports.writer.write({ jsonrpc: '2.0' });
    await vi.waitFor(() => {
        expect(messages).toEqual([{ jsonrpc: '2.0', method: 'in' }]);
        expect(far).toEqual([{ jsonrpc: '2.0' }]);
    });
    transport.close();
});

test('closing either end reports the close once', async () => {
    const near = new MessageChannel();
    const closedHere = listenTo(near.port1);
    closedHere.transport.close();
    closedHere.transport.close();
    expect(closedHere.closed).toHaveBeenCalledOnce();

    const far = new MessageChannel();
    const closedThere = listenTo(far.port1);
    far.port2.close();
    await vi.waitFor(() => expect(closedThere.closed).toHaveBeenCalledOnce());
    closedThere.transport.close();
    expect(closedThere.closed).toHaveBeenCalledOnce();
});

test('a port closed before anyone listens is reported to the first listener', () => {
    const { port1 } = new MessageChannel();
    const transport = openPortTransport(port1);
    transport.close();
    const closed = vi.fn();
    transport.transports.reader.onClose(closed);
    transport.transports.reader.listen(() => {});
    expect(closed).toHaveBeenCalledOnce();
});
