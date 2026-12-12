/**
 * A stand-in for serialosc with one grid plugged in: one UDP socket answers as
 * serialosc, another as the grid, which keeps the levels it was last sent.
 */
import { Server } from 'node-osc';

import type { OscMessage, OscValue } from '../serialosc';

export interface FakeSerialoscOptions {
    id?: string;
    type?: string;
    cols?: number;
    rows?: number;
    /** Whether the grid is plugged in from the start. */
    plugged?: boolean;
}

export interface FakeSerialosc {
    /** The port serialosc listens on. */
    port: number;
    devicePort: number;
    id: string;
    /** Every message the grid received, oldest first. */
    deviceMessages: OscMessage[];
    /** Every message serialosc received, oldest first. */
    serialoscMessages: OscMessage[];
    /** The lit grid, `levels[y * cols + x]`. */
    levels(): Uint8Array;
    press(x: number, y: number, down: boolean): void;
    /** Plugs the grid in or pulls it out, telling those who asked to be notified. */
    plug(): void;
    unplug(): void;
    /** Forgets who asked to be notified, as a restarted serialosc does. */
    restart(): void;
    close(): void;
}

const HOST = '127.0.0.1';

/** A server on a free port, recording each message it hears in `heard`
 *  and handing it to `onMessage`. */
function listen(
    heard: OscMessage[],
    onMessage: (message: OscMessage) => void,
): Promise<Server> {
    return new Promise((resolve) => {
        const server: Server = new Server(0, HOST, () => resolve(server));
        server.on('message', ([address, ...args]: [string, ...OscValue[]]) => {
            const message = { address, args };
            heard.push(message);
            onMessage(message);
        });
    });
}

const num = (arg: OscValue | undefined) => (typeof arg === 'number' ? arg : 0);
const str = (arg: OscValue | undefined) => (typeof arg === 'string' ? arg : '');

export async function startFakeSerialosc(
    options: FakeSerialoscOptions = {},
): Promise<FakeSerialosc> {
    const id = options.id ?? 'm1000123';
    const type = options.type ?? 'monome 128';
    const cols = options.cols ?? 16;
    const rows = options.rows ?? 8;
    let plugged = options.plugged ?? true;

    const levels = new Uint8Array(cols * rows);
    const deviceMessages: OscMessage[] = [];
    const serialoscMessages: OscMessage[] = [];
    let notifyTargets: number[] = [];
    let appPort = 0;
    let prefix = '/monome';

    const send = (
        from: Server,
        to: number,
        address: string,
        args: OscValue[],
    ) => void from.send([address, ...args], to, HOST);
    const deviceArgs = () => [id, type, device.port];

    const serialosc = await listen(serialoscMessages, (message) => {
        const replyPort = num(message.args[1]);
        if (message.address === '/serialosc/list' && plugged) {
            send(serialosc, replyPort, '/serialosc/device', deviceArgs());
        } else if (message.address === '/serialosc/notify') {
            notifyTargets.push(replyPort);
        }
    });

    const setLevel = (x: number, y: number, level: number) => {
        if (x < cols && y < rows) levels[y * cols + x] = level;
    };

    const device = await listen(deviceMessages, ({ address, args }) => {
        if (address === '/sys/port') appPort = num(args[0]);
        else if (address === '/sys/prefix') prefix = str(args[0]);
        else if (address === '/sys/info') {
            const to = num(args[1]);
            send(device, to, '/sys/id', [id]);
            send(device, to, '/sys/size', [cols, rows]);
        } else if (address === `${prefix}/grid/led/level/all`) {
            levels.fill(num(args[0]));
        } else if (address === `${prefix}/grid/led/level/map`) {
            const [x0, y0] = [num(args[0]), num(args[1])];
            for (let i = 0; i < 64; i++) {
                setLevel(
                    x0 + (i % 8),
                    y0 + Math.floor(i / 8),
                    num(args[2 + i]),
                );
            }
        }
    });

    const notify = (address: string) => {
        const targets = notifyTargets;
        notifyTargets = [];
        for (const to of targets) send(serialosc, to, address, deviceArgs());
    };

    return {
        port: serialosc.port,
        devicePort: device.port,
        id,
        deviceMessages,
        serialoscMessages,
        levels: () => levels.slice(),
        press: (x, y, down) =>
            send(device, appPort, `${prefix}/grid/key`, [x, y, down ? 1 : 0]),
        plug: () => {
            plugged = true;
            notify('/serialosc/add');
        },
        unplug: () => {
            plugged = false;
            notify('/serialosc/remove');
        },
        restart: () => {
            notifyTargets = [];
        },
        close: () => {
            void serialosc.close(() => {});
            void device.close(() => {});
        },
    };
}
