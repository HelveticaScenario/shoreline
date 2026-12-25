/** A language client on a fake editor and server, set up before each test. */
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { activeLanguageClient, startLanguageClient } from '../languageClient';
import { FakeLanguageServer, MARKER, main } from './fakeLanguageServer';
import { fakeMonaco } from './fakeMonaco';
import { fakeVscode } from './fakeVscode';

vi.mock('vscode', async () => (await import('./fakeVscode')).fakeVscode.module);
vi.mock('vscode-languageclient', async () =>
    (await import('./fakeVscode')).loadLanguageClient(),
);
vi.mock('monaco-languageclient', async () =>
    (await import('./fakeVscode')).loadMonacoLanguageClient(),
);
vi.mock(
    '../../../../electronAPI',
    async () => (await import('./fakeLanguageServer')).fakeElectronAPI,
);

export const PATCH = 'file:///song.sl.mts';
export const PATCH_TEXT = "bass: $saw('c2')\n";
export const NO_CANCEL = {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose() {} }),
};

/** A client starts and stops in well under this, even on a busy machine. */
const WAIT = { interval: 5, timeout: 10_000 };

export let server: FakeLanguageServer;
export let editor: ReturnType<typeof fakeMonaco>;
let client: { dispose(): void } | null = null;

export const start = () => {
    client = startLanguageClient(editor.monaco);
};
export const dispose = () => {
    client?.dispose();
    client = null;
};
export const running = () =>
    vi.waitFor(() => expect(activeLanguageClient()).not.toBeNull(), WAIT);
export const stopped = () =>
    vi.waitFor(() => expect(activeLanguageClient()).toBeNull(), WAIT);
/** Until the server has all a client sends as it starts. */
export const initialized = () =>
    vi.waitFor(() => expect(server.methods()).toContain('initialized'), WAIT);
/** Until everything the running client sent so far has reached the server. */
export const settled = async () => {
    await activeLanguageClient()!.sendRequest(MARKER);
};

export const openPatch = () => {
    editor.addModel(PATCH, PATCH_TEXT);
    return fakeVscode.openDocument(PATCH, PATCH_TEXT);
};

/** Promises that failed with nobody to hear, during the current test. */
const unheard: unknown[] = [];
process.on('unhandledRejection', (reason) => unheard.push(reason));

beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    server = new FakeLanguageServer();
    editor = fakeMonaco();
    main.connect = (id) => server.handPort(id);
});

afterEach(async () => {
    dispose();
    server.closeAll();
    await stopped();
    fakeVscode.reset();
    expect(unheard.splice(0)).toEqual([]);
});
