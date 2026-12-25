import {
    AbstractMessageReader,
    AbstractMessageWriter,
    Emitter,
    type DataCallback,
    type Disposable,
    type Message,
    type MessageTransports,
} from 'vscode-languageclient';

/** Reports a closed port, which the client's own reader never does: requests
 *  sent through it would wait for good. */
class PortReader extends AbstractMessageReader {
    private readonly messages = new Emitter<Message>();
    private closed = false;

    constructor(port: MessagePort) {
        super();
        port.onmessage = (event) => this.messages.fire(event.data);
    }

    listen(callback: DataCallback): Disposable {
        const listening = this.messages.event(callback);
        // A port that closed before anyone listened is reported here.
        if (this.closed) {
            this.fireClose();
        }
        return listening;
    }

    reportClosed(): void {
        this.closed = true;
        this.fireClose();
    }
}

class PortWriter extends AbstractMessageWriter {
    constructor(private readonly port: MessagePort) {
        super();
    }

    async write(message: Message): Promise<void> {
        this.port.postMessage(message);
    }

    end(): void {}
}

export interface PortTransport {
    readonly transports: MessageTransports;
    /** Closes the port, which ends the connection reading it. */
    close(): void;
}

/**
 * JSON-RPC over one `MessagePort`. The connection ends, and its pending
 * requests fail, as soon as either side closes the port.
 */
export function openPortTransport(port: MessagePort): PortTransport {
    const reader = new PortReader(port);
    let open = true;
    const close = () => {
        if (!open) {
            return;
        }
        open = false;
        port.close();
        reader.reportClosed();
    };
    port.addEventListener('close', close);
    return { close, transports: { reader, writer: new PortWriter(port) } };
}
