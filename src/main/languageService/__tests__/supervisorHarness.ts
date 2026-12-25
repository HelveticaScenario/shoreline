import * as fs from 'node:fs';
import type { WebContents } from 'electron';
import { afterEach, beforeEach, vi } from 'vitest';
import type { RunRecords } from '../../../lsp/protocol';
import type { LanguageStatus } from '../../../shared/languageTooling';
import { LspSupervisor } from '../supervisor';
import { FakeSender, forked, resetFakeElectron } from './fakeElectron';

vi.mock('electron', async () => (await import('./fakeElectron')).fakeElectron);

const entry = vi.hoisted(() => ({ exists: true }));
vi.mock('node:fs', async (importOriginal) => {
    const original = await importOriginal<typeof fs>();
    return {
        ...original,
        existsSync: (file: string) =>
            file.endsWith('shoreline-lsp.mjs')
                ? entry.exists
                : original.existsSync(file),
    };
});

export { entry };

export const DECLARATIONS = {
    docsIndex: { bySymbol: {}, entries: [] },
    libSource: 'declare const $sine: number;',
    schemas: [],
};

export const RECORDS: RunRecords = {
    mono: [],
    outputs: [],
    uri: 'file:///a.sl',
    version: 3,
};

export const OK_RESULT = {
    jsCode: '',
    sourceMapText: '',
    status: 'ok',
} as const;

export let supervisor: LspSupervisor;
export let sender: FakeSender;
export let statuses: LanguageStatus[];
let getDeclarations: () => typeof DECLARATIONS;
export let kills: [number, unknown][];

export const connect = (id: string) =>
    supervisor.connectClient(sender as unknown as WebContents, id);
export const server = () => supervisor.status.server;
export const latest = () => forked.at(-1)!;
export const compile = () => supervisor.compileForRuntime({ source: 'a' });

/** Makes `make` what the next server's declarations come from. */
export function declareWith(make: () => typeof DECLARATIONS): void {
    getDeclarations = make;
}

/** Gives each test of a file a supervisor of its own. */
export function setUpSupervisor(): void {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        kills = [];
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
            kills.push([pid, signal]);
            const child = forked.find((c) => c.pid === pid);
            child?.crash();
            return true;
        });
        resetFakeElectron();
        entry.exists = true;
        sender = new FakeSender();
        statuses = [];
        getDeclarations = () => DECLARATIONS;
        supervisor = new LspSupervisor({
            getDeclarations: () => getDeclarations(),
            onStatus: (status) => statuses.push(status),
        });
    });

    afterEach(() => {
        supervisor.shutdown();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });
}
