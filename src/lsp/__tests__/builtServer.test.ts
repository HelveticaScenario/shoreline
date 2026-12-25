import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { initialize } from './lspTestHarness';
import {
    buildServer,
    spawnServer,
    type BuiltServer,
    type StdioServer,
} from './stdioHarness';

let built: BuiltServer;
let server: StdioServer;
const others: StdioServer[] = [];

/** Another server, stopped when its test ends. */
function spawnAnother(options?: { tsc?: string }): StdioServer {
    const other = spawnServer(built, options);
    others.push(other);
    return other;
}

/** Opens `text` and hovers the last place `needle` appears in it. */
function hover(uri: string, text: string, needle: string): Promise<any> {
    server.open(uri, text);
    return server.request('textDocument/hover', {
        position: { character: text.lastIndexOf(needle) + 1, line: 0 },
        textDocument: { uri },
    });
}

function format(client: StdioServer, uri: string): Promise<any> {
    return client.request('textDocument/formatting', {
        options: { insertSpaces: true, tabSize: 2 },
        textDocument: { uri },
    });
}

beforeAll(async () => {
    built = await buildServer();
    server = spawnServer(built);
    await initialize(server);
}, 60_000);

afterEach(async () => {
    for (const other of others.splice(0)) {
        other.kill();
        await other.exited;
    }
});

afterAll(async () => {
    server?.kill();
    await server?.exited;
    built?.remove();
});

test('the built server hovers and reports diagnostics', async () => {
    const uri = 'file:///built.sl';
    const text = "kick: $saw('c2').nope()";
    const result = await hover(uri, text, '$saw');
    expect(JSON.stringify(result)).toContain('$saw');
    const items = await server.diagnostics(uri);
    expect(items.map(({ code }) => code)).toEqual([2339]);
}, 20_000);

test.each([
    ['with code 0 after shutdown', true, 0],
    ['with code 1 without shutdown', false, 1],
])(
    'exit ends the process %s, while stdin stays open',
    async (_name, shutdown, code) => {
        const other = spawnAnother();
        await initialize(other);
        if (shutdown) {
            expect(await other.request('shutdown')).toBeNull();
        }
        other.notify('exit');
        expect(await other.exited).toBe(code);
    },
);

test('exit without shutdown ends with code 1, though stdin closes after it', async () => {
    const other = spawnAnother();
    await initialize(other);
    other.notify('exit');
    other.closeInput();
    expect(await other.exited).toBe(1);
});

test.each<[string, any]>([
    ['null', null],
    ['a number', 7],
    ['a list', []],
    ['an empty message', {}],
    ['$/cancelRequest without params', { method: '$/cancelRequest' }],
    [
        '$/cancelRequest with null params',
        { method: '$/cancelRequest', params: null },
    ],
    ...['didOpen', 'didChange', 'didClose'].flatMap((name) => {
        const method = `textDocument/${name}`;
        return [
            [`${method} without params`, { method }],
            [
                `${method} with no text`,
                {
                    method,
                    params: { textDocument: { uri: 'file:///malformed.sl' } },
                },
            ],
        ] as [string, any][];
    }),
])('the server survives %s', async (_name, message) => {
    server.send(message);
    const uri = 'file:///after-malformed.sl';
    expect(await hover(uri, 'bass: $saw(1)', '$saw')).not.toBeNull();
    expect(server.stderr()).not.toContain('Unhandled');
});

test.skipIf(process.platform === 'win32')(
    'a tsc that dies as it starts leaves the server running',
    async () => {
        const tsc = path.join(built.dir, 'dying-tsc');
        fs.writeFileSync(tsc, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        const other = spawnAnother({ tsc });
        await initialize(other);
        const uri = 'file:///dying.sl';
        other.open(uri, 'const   n = 1');
        await other.diagnostics(uri).catch(() => {});
        expect(await format(other, uri)).not.toEqual([]);
        expect(other.stderr()).not.toContain('Unhandled');
    },
);
