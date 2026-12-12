/**
 * monome grids through serialosc: discovery on its UDP port, then each grid on
 * its own port. Every reply, from serialosc or a grid, arrives on one local
 * socket; a grid's messages are told apart by the port they come from.
 */
import type { RemoteInfo } from 'node:dgram';
import { Server } from 'node-osc';
import type { GridSurface } from './surface';
import type {
    GridDeviceInfo,
    GridDevicesState,
} from '../../shared/grid/devices';

const HOST = '127.0.0.1';
const PREFIX = '/shoreline';
const DEFAULT_SERIALOSC_PORT = 12002;
const DEFAULT_POLL_MS = 2000;
const QUAD = 8;

/** An OSC argument as serialosc sends it: an int32 or a string. */
export type OscValue = number | string;

export interface OscMessage {
    address: string;
    args: OscValue[];
}

export interface SerialOscOptions {
    serialoscPort?: number;
    /** How often to ask serialosc for its grids, so one started later is found. */
    pollMs?: number;
}

interface Device {
    id: string;
    type: string;
    port: number;
    /** 0 until the grid reports its size. */
    cols: number;
    rows: number;
}

/** Whether a grid of `cols` × `rows` can play the 16×8 layout; a 16×16 plays
 *  it on its top half. */
const fits = ({ cols, rows }: Device) => cols >= 16 && rows >= 8;

/** Whether serialosc's `type` names a grid with 16 levels of light: not an
 *  arc, nor a grid whose lights are only on or off. */
const isVaribrightGrid = (type: string) =>
    !/\barc\b|40h|series|arduinome/i.test(type);

/** The `ssi` arguments of `/serialosc/device`, `add` and `remove`. */
function deviceArgs(args: OscValue[]): [string, string, number] | null {
    const [id, type, port] = args;
    return typeof id === 'string' &&
        typeof type === 'string' &&
        typeof port === 'number'
        ? [id, type, port]
        : null;
}

function ints(args: OscValue[], count: number): number[] | null {
    const out = args.slice(0, count);
    return out.length === count && out.every((arg) => typeof arg === 'number')
        ? out.map(Math.trunc)
        : null;
}

/**
 * One connection to one grid at one size. Retired when the grid goes away or
 * reports a new size; a retired surface draws nothing and reports no keys.
 */
class SerialOscSurface implements GridSurface {
    readonly cols: number;
    readonly rows: number;
    private readonly listeners = new Set<
        (x: number, y: number, down: boolean) => void
    >();
    /** The payload last sent per quad, row-major; null forces a send. */
    private readonly sent: (number[] | null)[];
    private retired = false;

    constructor(
        readonly device: Device,
        private readonly send: (address: string, args: OscValue[]) => void,
    ) {
        this.cols = device.cols;
        this.rows = device.rows;
        const quads = Math.ceil(this.cols / QUAD) * Math.ceil(this.rows / QUAD);
        this.sent = new Array<number[] | null>(quads).fill(null);
        this.send(`${PREFIX}/grid/led/level/all`, [0]);
    }

    draw(levels: Uint8Array): void {
        if (this.retired) return;
        const quadCols = Math.ceil(this.cols / QUAD);
        this.sent.forEach((last, q) => {
            const x0 = (q % quadCols) * QUAD;
            const y0 = Math.floor(q / quadCols) * QUAD;
            const payload = this.quadPayload(levels, x0, y0);
            if (last && payload.every((v, i) => v === last[i])) return;
            this.sent[q] = payload;
            this.send(`${PREFIX}/grid/led/level/map`, [x0, y0, ...payload]);
        });
    }

    /** The quad's 64 levels, row by row. */
    private quadPayload(levels: Uint8Array, x0: number, y0: number): number[] {
        const payload: number[] = [];
        for (let y = y0; y < y0 + QUAD; y++) {
            for (let x = x0; x < x0 + QUAD; x++) {
                const inside = x < this.cols && y < this.rows;
                payload.push(
                    inside ? Math.min(15, levels[y * this.cols + x] ?? 0) : 0,
                );
            }
        }
        return payload;
    }

    keys(onKey: (x: number, y: number, down: boolean) => void): () => void {
        if (this.retired) return () => {};
        this.listeners.add(onKey);
        return () => this.listeners.delete(onKey);
    }

    key(x: number, y: number, down: boolean): void {
        for (const listener of [...this.listeners]) listener(x, y, down);
    }

    retire(): void {
        this.retired = true;
        this.listeners.clear();
    }
}

export class SerialOsc {
    private readonly serialoscPort: number;
    private readonly pollMs: number;
    private server: Server | null = null;
    private poll: NodeJS.Timeout | null = null;
    private ourPort = 0;
    private answered = false;
    private warned = false;
    private readonly known = new Map<string, Device>();
    /** The grids serialosc reported since the last poll. */
    private readonly listed = new Set<string>();
    private readonly surfaces = new Map<string, SerialOscSurface>();
    private readonly changeListeners = new Set<() => void>();

    constructor(options: SerialOscOptions = {}) {
        this.serialoscPort = options.serialoscPort ?? DEFAULT_SERIALOSC_PORT;
        this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    }

    /** `running` once serialosc has answered. */
    get status(): GridDevicesState['status'] {
        return this.answered ? 'running' : 'searching';
    }

    /** The connected grids that fit the layout, by id. */
    get devices(): GridDeviceInfo[] {
        return [...this.known.values()]
            .filter(fits)
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .map(({ id, type, cols, rows }) => ({
                id,
                type,
                cols,
                rows,
            }));
    }

    /** The grid `id`; a new surface whenever it reconnects or changes size. */
    surfaceFor(id: string): GridSurface | null {
        return this.surfaces.get(id) ?? null;
    }

    /** Calls `cb` when the status, the grids, a grid's size or a surface
     *  change. */
    onChange(cb: () => void): () => void {
        this.changeListeners.add(cb);
        return () => this.changeListeners.delete(cb);
    }

    start(): Promise<void> {
        if (this.server) return Promise.resolve();
        return new Promise((resolve) => {
            const server = new Server(0, HOST, () => {
                this.ourPort = server.port;
                this.askSerialosc('/serialosc/list');
                this.askSerialosc('/serialosc/notify');
                this.poll = setInterval(() => {
                    this.dropUnlisted();
                    this.askSerialosc('/serialosc/list');
                }, this.pollMs);
                this.poll.unref();
                resolve();
            });
            this.server = server;
            // A malformed message comes with where it came from, and is dropped.
            server.on('error', (err: Error, from?: RemoteInfo) => {
                if (!from) this.warn(err);
            });
            server.on(
                'message',
                (
                    [address, ...args]: [string, ...OscValue[]],
                    from: RemoteInfo,
                ) => this.receive({ address, args }, from.port),
            );
        });
    }

    stop(): void {
        if (this.poll) clearInterval(this.poll);
        this.poll = null;
        for (const surface of this.surfaces.values()) surface.retire();
        this.surfaces.clear();
        this.known.clear();
        this.listed.clear();
        this.answered = false;
        try {
            void this.server?.close(() => {});
        } catch {
            // Already closed by a socket error.
        }
        this.server = null;
    }

    private send(port: number, address: string, args: OscValue[]): void {
        void this.server?.send(
            [address, ...args],
            port,
            HOST,
            (err?: Error) => {
                if (err) this.warn(err);
            },
        );
    }

    private askSerialosc(address: string): void {
        this.send(this.serialoscPort, address, [HOST, this.ourPort]);
    }

    private warn(err: Error): void {
        if (this.warned) return;
        this.warned = true;
        console.warn('[grid] serialosc socket error:', err.message);
    }

    private receive(message: OscMessage, fromPort: number): void {
        if (message.address.startsWith('/serialosc/')) {
            this.receiveSerialosc(message);
            return;
        }
        const device = [...this.known.values()].find(
            (d) => d.port === fromPort,
        );
        if (device) this.receiveDevice(device, message);
    }

    private receiveSerialosc({ address, args }: OscMessage): void {
        const info = deviceArgs(args);
        if (!info) return;
        const [id, type, port] = info;
        const wasAnswered = this.answered;
        this.answered = true;
        let changed = !wasAnswered;
        if (address === '/serialosc/device' || address === '/serialosc/add') {
            if (isVaribrightGrid(type))
                changed = this.add(id, type, port) || changed;
        } else if (address === '/serialosc/remove') {
            changed = this.drop(id) || changed;
        } else {
            return;
        }
        // serialosc notifies once per request.
        if (address !== '/serialosc/device' || !wasAnswered) {
            this.askSerialosc('/serialosc/notify');
        }
        if (changed) this.changed();
    }

    /**
     * Drops the grids the last poll didn't list, so an unplug is noticed even
     * when serialosc restarted and forgot it was asked to notify.
     */
    private dropUnlisted(): void {
        let changed = false;
        for (const id of [...this.known.keys()]) {
            if (!this.listed.has(id)) changed = this.drop(id) || changed;
        }
        this.listed.clear();
        if (changed) this.changed();
    }

    private add(id: string, type: string, port: number): boolean {
        this.listed.add(id);
        if (this.known.get(id)?.port === port) return false;
        const existing = this.drop(id);
        this.known.set(id, { id, type, port, cols: 0, rows: 0 });
        this.setUp(port);
        return existing;
    }

    private drop(id: string): boolean {
        if (!this.known.delete(id)) return false;
        this.surfaces.get(id)?.retire();
        this.surfaces.delete(id);
        return true;
    }

    private setUp(port: number): void {
        this.send(port, '/sys/port', [this.ourPort]);
        this.send(port, '/sys/host', [HOST]);
        this.send(port, '/sys/prefix', [PREFIX]);
        this.send(port, '/sys/info', [HOST, this.ourPort]);
    }

    private receiveDevice(device: Device, { address, args }: OscMessage) {
        if (address === '/sys/size') {
            const size = ints(args, 2);
            if (!size || size[0] <= 0 || size[1] <= 0) return;
            if (size[0] === device.cols && size[1] === device.rows) return;
            [device.cols, device.rows] = size;
            if (fits(device)) {
                this.connect(device);
            } else {
                this.surfaces.get(device.id)?.retire();
                this.surfaces.delete(device.id);
            }
            this.changed();
        } else if (address === `${PREFIX}/grid/key`) {
            const key = ints(args, 3);
            if (key)
                this.surfaces.get(device.id)?.key(key[0], key[1], key[2] !== 0);
        }
    }

    /** Replaces the grid's surface with one at its current port and size. */
    private connect(device: Device): void {
        this.surfaces.get(device.id)?.retire();
        this.surfaces.set(
            device.id,
            new SerialOscSurface(device, (address, args) =>
                this.send(device.port, address, args),
            ),
        );
    }

    private changed(): void {
        for (const cb of [...this.changeListeners]) cb();
    }
}

export function devicesState(
    serialosc: SerialOsc,
    selected: string | null,
): GridDevicesState {
    return { status: serialosc.status, devices: serialosc.devices, selected };
}
