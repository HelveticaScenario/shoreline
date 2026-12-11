import { afterEach, describe, expect, it } from 'vitest';
import { SerialOsc, devicesState } from '../serialosc';
import { startFakeSerialosc, type FakeSerialosc } from './fakeSerialosc';
import type { OscMessage } from '../osc';

async function until(check: () => boolean, ms = 2000): Promise<void> {
    const end = Date.now() + ms;
    while (!check()) {
        if (Date.now() > end) throw new Error('timed out');
        await new Promise((r) => setTimeout(r, 5));
    }
}

const settle = () => new Promise((r) => setTimeout(r, 50));

const cleanups: (() => void)[] = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
});

async function connect(
    options: Parameters<typeof startFakeSerialosc>[0],
): Promise<{ fake: FakeSerialosc; client: SerialOsc }> {
    const fake = await startFakeSerialosc(options);
    const client = new SerialOsc({ serialoscPort: fake.port, pollMs: 50 });
    cleanups.push(
        () => fake.close(),
        () => client.stop(),
    );
    await client.start();
    return { fake, client };
}

const addresses = (messages: OscMessage[]) => messages.map((m) => m.address);
const levelMaps = (messages: OscMessage[]) =>
    messages.filter((m) => m.address === '/shoreline/grid/led/level/map');

describe('SerialOsc', () => {
    it('finds a grid by listing, sets it up and learns its size', async () => {
        const { fake, client } = await connect({ cols: 8, rows: 8 });
        await until(() => client.devices[0]?.cols === 8);
        expect(client.status).toBe('running');
        expect(devicesState(client, null)).toEqual({
            status: 'running',
            devices: [{ id: 'm1000123', type: 'monome 128', cols: 8, rows: 8 }],
            selected: null,
        });
        expect(addresses(fake.deviceMessages).slice(0, 4)).toEqual([
            '/sys/port',
            '/sys/host',
            '/sys/prefix',
            '/sys/info',
        ]);
        expect(fake.deviceMessages[2].args[0]).toEqual({
            type: 's',
            value: '/shoreline',
        });
        const surface = client.surfaceFor('m1000123');
        expect([surface?.cols, surface?.rows, surface?.varibright]).toEqual([
            8,
            8,
            true,
        ]);
    });

    it('stays searching until serialosc answers', async () => {
        const { fake, client } = await connect({ plugged: false });
        await until(
            () =>
                addresses(fake.serialoscMessages).filter(
                    (a) => a === '/serialosc/list',
                ).length >= 3,
        );
        expect(client.status).toBe('searching');
        expect(client.devices).toEqual([]);
    });

    it('follows add and remove notifications, asking again after each', async () => {
        const { fake, client } = await connect({ plugged: false });
        let changes = 0;
        client.onChange(() => changes++);
        await until(() =>
            addresses(fake.serialoscMessages).includes('/serialosc/notify'),
        );
        fake.plug();
        await until(() => client.devices.length === 1);
        expect(changes).toBeGreaterThan(0);
        await until(
            () =>
                addresses(fake.serialoscMessages).filter(
                    (a) => a === '/serialosc/notify',
                ).length >= 2,
        );
        const surface = client.surfaceFor(fake.id);
        expect(surface).not.toBeNull();
        fake.unplug();
        await until(() => client.devices.length === 0);
        expect(client.surfaceFor(fake.id)).toBeNull();
        await until(
            () =>
                addresses(fake.serialoscMessages).filter(
                    (a) => a === '/serialosc/notify',
                ).length >= 3,
        );
    });

    it('drops a grid the poll stops listing, notified or not', async () => {
        const { fake, client } = await connect({});
        await until(() => client.devices.length === 1);
        fake.restart();
        fake.unplug();
        await until(() => client.devices.length === 0);
        expect(client.surfaceFor(fake.id)).toBeNull();
    });

    it('leaves arcs out', async () => {
        const { fake, client } = await connect({ type: 'monome arc 4' });
        await until(
            () =>
                addresses(fake.serialoscMessages).filter(
                    (a) => a === '/serialosc/list',
                ).length >= 2,
        );
        await settle();
        expect(client.status).toBe('running');
        expect(client.devices).toEqual([]);
        expect(fake.deviceMessages).toEqual([]);
    });

    it('delivers keys to the surface until unsubscribed', async () => {
        const { fake, client } = await connect({});
        await until(() => client.surfaceFor(fake.id) !== null);
        await until(() => addresses(fake.deviceMessages).includes('/sys/info'));
        const keys: [number, number, boolean][] = [];
        const off = client
            .surfaceFor(fake.id)!
            .keys((x, y, down) => keys.push([x, y, down]));
        fake.press(3, 5, true);
        fake.press(3, 5, false);
        await until(() => keys.length === 2);
        expect(keys).toEqual([
            [3, 5, true],
            [3, 5, false],
        ]);
        off();
        fake.press(1, 1, true);
        await settle();
        expect(keys.length).toBe(2);
    });

    it('sends only the quads that changed, and everything after a reconnect', async () => {
        const { fake, client } = await connect({});
        await until(() => client.devices[0]?.cols === 16);
        const surface = client.surfaceFor(fake.id)!;
        const levels = new Uint8Array(16 * 8);
        levels[2] = 15;
        surface.draw(levels);
        await until(() => levelMaps(fake.deviceMessages).length === 2);
        expect(fake.levels()).toEqual(levels);

        levels[8 + 3 * 16] = 7;
        surface.draw(levels);
        surface.draw(levels);
        await until(() => levelMaps(fake.deviceMessages).length === 3);
        await settle();
        const maps = levelMaps(fake.deviceMessages);
        expect(maps.length).toBe(3);
        expect(maps[2].args.slice(0, 2).map((a) => a.value)).toEqual([8, 0]);
        expect(fake.levels()).toEqual(levels);

        fake.unplug();
        await until(() => client.surfaceFor(fake.id) === null);
        fake.plug();
        await until(() => client.surfaceFor(fake.id) !== null);
        await until(() =>
            addresses(fake.deviceMessages).includes(
                '/shoreline/grid/led/level/all',
            ),
        );
        surface.draw(levels);
        await settle();
        expect(levelMaps(fake.deviceMessages).length).toBe(3);
        client.surfaceFor(fake.id)!.draw(levels);
        await until(() => levelMaps(fake.deviceMessages).length === 5);
        expect(fake.levels()).toEqual(levels);
    });

    it('lights a mono-bright grid with row masks', async () => {
        const { fake, client } = await connect({
            type: 'monome 40h',
            cols: 8,
            rows: 8,
        });
        await until(() => client.devices[0]?.cols === 8);
        const surface = client.surfaceFor(fake.id)!;
        expect(surface.varibright).toBe(false);
        const levels = new Uint8Array(64);
        levels[1] = 8;
        levels[2] = 7;
        levels[8 + 3] = 15;
        surface.draw(levels);
        await until(() =>
            addresses(fake.deviceMessages).includes('/shoreline/grid/led/map'),
        );
        const map = fake.deviceMessages.find(
            (m) => m.address === '/shoreline/grid/led/map',
        )!;
        expect(map.args.map((a) => a.value)).toEqual([
            0, 0, 0b10, 0b1000, 0, 0, 0, 0, 0, 0,
        ]);
        expect(levelMaps(fake.deviceMessages)).toEqual([]);
    });
});
