import { expect, test } from 'vitest';
import { LSPErrorCodes, type InlayHint } from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import { atCursor, EVERYTHING } from './cursorText';
import { open, quickFixes } from './quickFixHarness';
import { client, startClient } from './sharedClient';

startClient();

/** A chain of calls nests one node in the next, as deep as the chain is long. */
const chain = (calls: number) =>
    `$stereo($saw('c2'), $saw('c3'))${'.lpf(g, 1)'.repeat(calls)}`;

test('every call of a chain of 1000 has its hint', async () => {
    const uri = open(`const g = $sine(1)\nlead: ${chain(1000)}.enosc()\n`);
    const hints = await client.request<InlayHint[]>('textDocument/inlayHint', {
        range: EVERYTHING,
        textDocument: { uri },
    });
    expect(hints.length).toBeGreaterThan(1000);
    expect(hints.map(({ label }) => label)).toContainEqual(
        expect.stringContaining('.mono()'),
    );
});

test('a chain of 3000 calls leaves the fixes of another line', async () => {
    const { position, text } = atCursor(
        `const g = 1\nlead: ${chain(3000)}\nkick: $pulse('a3', { width: |2 })\n`,
    );
    const uri = open(text);
    const fixes = await quickFixes(uri, { end: position, start: position }, []);
    expect(fixes.length).toBeGreaterThan(0);
});

test('a patch nested too deeply to format says so', async () => {
    const uri = open(`lead: ${chain(3000)}\n`);
    await expect(
        client.request('textDocument/formatting', {
            options: { insertSpaces: true, tabSize: 4 },
            textDocument: { uri },
        }),
    ).rejects.toMatchObject({
        code: LSPErrorCodes.RequestFailed,
        message: 'This patch is nested too deeply to format',
    });
});

test('a statement nested too deeply to format stays as it is', async () => {
    const uri = open(`lead:   ${chain(3000)}\n`);
    const answer = await client.request('shoreline/formatStatement', {
        position: { character: 0, line: 0 },
        textDocument: { uri, version: 1 },
    });
    expect(answer).toMatchObject({ edits: [] });
});

test('a misspelt name after a chain of 1000 calls has its fix', async () => {
    const text = `const g = 1\nlead: ${chain(1000)}.lfp(2)\n`;
    const uri = open(text);
    const at = new LineIndex(text).positionAt(text.indexOf('lfp'));
    const range = { end: { ...at, character: at.character + 3 }, start: at };
    const fixes = await quickFixes(uri, range, [
        { code: 2339, message: '', range },
    ]);
    expect(fixes.map(({ title }) => title)).toContain(
        "Change spelling to 'lpf'",
    );
});
