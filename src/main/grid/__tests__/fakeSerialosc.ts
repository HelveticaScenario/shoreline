/**
 * A stand-in for serialosc with one grid plugged in: one UDP socket answers as
 * serialosc, another as the grid, which keeps the levels it was last sent.
 */
import dgram from 'node:dgram';
import {
    decodeOsc,
    encodeOsc,
    oscInt,
    oscString,
    type OscArg,
    type OscMessage,
} from '../osc';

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
    /** The lit grid, `levels[y * cols + x]`; a mono-bright light reads 15. */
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

function bound(socket: dgram.Socket): Promise<number> {
    return new Promise((resolve) =>
        socket.bind(0, HOST, () => resolve(socket.address().port)),
    );
}

const num = (arg: OscArg | undefined) =>
    arg && arg.type !== 's' ? arg.value : 0;
const str = (arg: OscArg | undefined) => (arg?.type === 's' ? arg.value : '');

export async function startFakeSerialosc(
    options: FakeSerialoscOptions = {},
): Promise<FakeSerialosc> {
    const id = options.id ?? 'm1000123';
    const type = options.type ?? 'monome 128';
    const cols = options.cols ?? 16;
    const rows = options.rows ?? 8;
    let plugged = options.plugged ?? true;

    const serialosc = dgram.createSocket('udp4');
    const device = dgram.createSocket('udp4');
    const port = await bound(serialosc);
    const devicePort = await bound(device);

    const levels = new Uint8Array(cols * rows);
    const deviceMessages: OscMessage[] = [];
    const serialoscMessages: OscMessage[] = [];
    let notifyTargets: number[] = [];
    let appPort = 0;
    let prefix = '/monome';

    const send = (
        from: dgram.Socket,
        to: number,
        address: string,
        args: OscArg[],
    ) => from.send(encodeOsc(address, args), to, HOST);
    const deviceArgs = () => [
        oscString(id),
        oscString(type),
        oscInt(devicePort),
    ];

    serialosc.on('message', (buf) => {
        const message = decodeOsc(buf);
        if (!message) return;
        serialoscMessages.push(message);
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

    device.on('message', (buf) => {
        const message = decodeOsc(buf);
        if (!message) return;
        deviceMessages.push(message);
        const { address, args } = message;
        if (address === '/sys/port') appPort = num(args[0]);
        else if (address === '/sys/prefix') prefix = str(args[0]);
        else if (address === '/sys/info') {
            const to = num(args[1]);
            send(device, to, '/sys/id', [oscString(id)]);
            send(device, to, '/sys/size', [oscInt(cols), oscInt(rows)]);
        } else if (address === `${prefix}/grid/led/level/all`) {
            levels.fill(num(args[0]));
        } else if (address === `${prefix}/grid/led/all`) {
            levels.fill(num(args[0]) ? 15 : 0);
        } else if (address === `${prefix}/grid/led/level/map`) {
            const [x0, y0] = [num(args[0]), num(args[1])];
            for (let i = 0; i < 64; i++) {
                setLevel(
                    x0 + (i % 8),
                    y0 + Math.floor(i / 8),
                    num(args[2 + i]),
                );
            }
        } else if (address === `${prefix}/grid/led/map`) {
            const [x0, y0] = [num(args[0]), num(args[1])];
            for (let y = 0; y < 8; y++) {
                const mask = num(args[2 + y]);
                for (let x = 0; x < 8; x++) {
                    setLevel(x0 + x, y0 + y, mask & (1 << x) ? 15 : 0);
                }
            }
        }
    });

    const notify = (address: string) => {
        const targets = notifyTargets;
        notifyTargets = [];
        for (const to of targets) send(serialosc, to, address, deviceArgs());
    };

    return {
        port,
        devicePort,
        id,
        deviceMessages,
        serialoscMessages,
        levels: () => levels.slice(),
        press: (x, y, down) =>
            send(device, appPort, `${prefix}/grid/key`, [
                oscInt(x),
                oscInt(y),
                oscInt(down ? 1 : 0),
            ]),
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
            serialosc.close();
            device.close();
        },
    };
}
