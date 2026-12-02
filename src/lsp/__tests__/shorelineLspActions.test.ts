import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type {
    CodeAction,
    Diagnostic,
    Hover,
    InlayHint,
    TextEdit,
} from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import type { CompileForRuntimeResponse } from '../protocol';
import {
    createLspTestClient,
    getRealDeclarations,
    type LspTestClient,
} from './lspTestHarness';

let client: LspTestClient;

beforeAll(async () => {
    client = await createLspTestClient();
}, 30_000);

afterAll(async () => {
    await client.dispose();
});

function applyEdits(text: string, edits: TextEdit[]): string {
    const lines = new LineIndex(text);
    const sorted = [...edits].sort((a, b) => {
        const aOff = lines.offsetAt(
            a.range.start.line,
            a.range.start.character,
        );
        const bOff = lines.offsetAt(
            b.range.start.line,
            b.range.start.character,
        );
        return bOff - aOff;
    });
    let out = text;
    for (const e of sorted) {
        const s = lines.offsetAt(e.range.start.line, e.range.start.character);
        const en = lines.offsetAt(e.range.end.line, e.range.end.character);
        out = out.slice(0, s) + e.newText + out.slice(en);
    }
    return out;
}

describe('shoreline-lsp refactors, quick fixes, hints, scale, reload & recovery', () => {
    test('extract constant, extract function (with free-var capture), and inline variable', async () => {
        const uri = 'file:///patch-refactor.sl';
        const src = 'const freq = 220\nkick: $saw(freq * 2)\n';
        client.open(uri, src, 1);

        const exprStart = src.indexOf('freq * 2');
        const lines = new LineIndex(src);
        const range = {
            end: lines.positionAt(exprStart + 'freq * 2'.length),
            start: lines.positionAt(exprStart),
        };

        const actions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [], only: ['refactor'] },
                range,
                textDocument: { uri },
            },
        );

        const extractConst = actions.find(
            (a) => a.kind === 'refactor.extract.constant',
        );
        expect(extractConst).toBeDefined();
        expect(extractConst!.command?.command).toBe(
            'shoreline.renameAtPosition',
        );
        const constEdits = (
            extractConst!.edit!.documentChanges![0] as { edits: TextEdit[] }
        ).edits;
        const afterConst = applyEdits(src, constEdits);
        expect(afterConst).toContain('const extracted = freq * 2');
        expect(afterConst).toContain('kick: $saw(extracted)');

        const extractFn = actions.find(
            (a) => a.kind === 'refactor.extract.function',
        );
        expect(extractFn).toBeDefined();
        const fnEdits = (
            extractFn!.edit!.documentChanges![0] as { edits: TextEdit[] }
        ).edits;
        const afterFn = applyEdits(src, fnEdits);
        expect(afterFn).toContain('function extractedFn(freq)');
        expect(afterFn).toContain('kick: $saw(extractedFn(freq))');

        // Inline variable on `freq`
        const freqPos = lines.positionAt(src.indexOf('freq'));
        const inlineActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [], only: ['refactor'] },
                range: { end: freqPos, start: freqPos },
                textDocument: { uri },
            },
        );
        const inlineVar = inlineActions.find(
            (a) => a.kind === 'refactor.inline.variable',
        );
        expect(inlineVar).toBeDefined();
        const inlineEdits = (
            inlineVar!.edit!.documentChanges![0] as { edits: TextEdit[] }
        ).edits;
        const afterInline = applyEdits(src, inlineEdits);
        expect(afterInline).not.toContain('const freq');
        expect(afterInline).toContain('220 * 2');

        client.close(uri);
    });

    test('quick fixes handle SL1001, TS2552 spelling, and literal <-> $slider', async () => {
        const uri = 'file:///patch-qf.sl';
        const src = "kick: $tr909.kick($'0 0').lpf(800)\n";
        client.open(uri, src, 1);

        const diags = (
            await client.request<{ items: Diagnostic[] }>(
                'textDocument/diagnostic',
                { textDocument: { uri } },
            )
        ).items;
        const quoteDiag = diags.find((d) => d.code === 'SL1001');
        expect(quoteDiag).toBeDefined();

        const quoteFixes = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [quoteDiag!], only: ['quickfix'] },
                range: quoteDiag!.range,
                textDocument: { uri },
            },
        );
        expect(quoteFixes.some((a) => a.title.includes('`0 0`'))).toBe(true);

        // Literal `800` -> `$slider(...)` with `shoreline.placeCursor`
        const lines = new LineIndex(src);
        const numPos = lines.positionAt(src.indexOf('800') + 1);
        const sliderFixes = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [], only: ['quickfix'] },
                range: { end: numPos, start: numPos },
                textDocument: { uri },
            },
        );
        const wrapSlider = sliderFixes.find((a) => a.title.includes('$slider'));
        expect(wrapSlider).toBeDefined();
        expect(wrapSlider!.command?.command).toBe('shoreline.placeCursor');

        // Spelling fix for `$saww` -> `$saw`
        const spellUri = 'file:///patch-spell.sl';
        const spellSrc = 'kick: $saww(220)\n';
        client.open(spellUri, spellSrc, 1);
        const spellDiags = (
            await client.request<{ items: Diagnostic[] }>(
                'textDocument/diagnostic',
                { textDocument: { uri: spellUri } },
            )
        ).items;
        const ts2552 = spellDiags.find(
            (d) => d.code === 2552 || d.code === 2551,
        );
        expect(ts2552).toBeDefined();
        const spellFixes = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [ts2552!], only: ['quickfix'] },
                range: ts2552!.range,
                textDocument: { uri: spellUri },
            },
        );
        expect(spellFixes.some((a) => a.title.includes("'$saw'"))).toBe(true);

        client.close(uri);
        client.close(spellUri);
    });

    test('inlay hints include runtime fallback records and formatting uses Prettier plugin', async () => {
        const uri = 'file:///patch-hints.sl';
        const src = '_S_kick: $saw(220)\n';
        client.open(uri, src, 1);
        client.server.updateRunResults(uri, [
            { column: 18, kind: 'mono', label: '.mono()', line: 1 },
        ]);

        const hints = await client.request<InlayHint[]>(
            'textDocument/inlayHint',
            {
                range: {
                    end: { character: 0, line: 2 },
                    start: { character: 0, line: 0 },
                },
                textDocument: { uri },
            },
        );
        expect(hints.some((h) => h.label === '.mono()')).toBe(true);

        const edits = await client.request<TextEdit[]>(
            'textDocument/formatting',
            {
                options: { insertSpaces: true, tabSize: 4 },
                textDocument: { uri },
            },
        );
        expect(applyEdits(src, edits).trim()).toBe('S__kick: $saw(220)');
        client.close(uri);
    });

    test('docs examples produce zero diagnostics and open lazily with isolation', async () => {
        for (let i = 0; i < 25; i++) {
            client.open(
                `file:///shoreline-docs/examples/ex-${i}.sl`,
                `kick: $saw(${110 + i})`,
                1,
            );
        }
        const docUri = 'file:///shoreline-docs/examples/ex-0.sl';
        const diags = await client.request<{ items: Diagnostic[] }>(
            'textDocument/diagnostic',
            { textDocument: { uri: docUri } },
        );
        expect(diags.items).toEqual([]);

        // Lazy hover works on a docs example
        const hover = await client.request<Hover | null>('textDocument/hover', {
            position: { character: 7, line: 0 },
            textDocument: { uri: docUri },
        });
        expect(hover).not.toBeNull();
    });

    test('declarations hot-reload updates checker without restarting server', async () => {
        const { libSource, docsIndex, schemas } = getRealDeclarations();
        const uri = 'file:///patch-hotreload.sl';
        client.open(uri, 'kick: $hotReloadTestGlobal()', 1);

        const before = (
            await client.request<{ items: Diagnostic[] }>(
                'textDocument/diagnostic',
                { textDocument: { uri } },
            )
        ).items;
        expect(
            before.some((d) =>
                /hotReloadTestGlobal/.test(
                    typeof d.message === 'string' ? d.message : d.message.value,
                ),
            ),
        ).toBe(true);

        const extended =
            libSource +
            '\ndeclare global { function $hotReloadTestGlobal(): Collection; }\n';
        await client.server.updateDeclarations(extended, docsIndex, schemas);

        const after = (
            await client.request<{ items: Diagnostic[] }>(
                'textDocument/diagnostic',
                { textDocument: { uri } },
            )
        ).items;
        expect(after).toEqual([]);

        await client.server.updateDeclarations(libSource, docsIndex, schemas);
        client.close(uri);
    });

    test('compileForRuntime emits runnable JS, V3 SourceMap, and callSiteLiterals', async () => {
        const uri = 'file:///patch-compile.sl';
        const src = 'kick: $saw($slider(220, 50, 1000))';
        client.open(uri, src, 1);

        const res = await client.request<CompileForRuntimeResponse>(
            'shoreline/compileForRuntime',
            {
                requestId: 'r1',
                source: src,
                type: 'compileForRuntime',
                uri,
                version: 1,
            },
        );
        expect(res.error).toBeUndefined();
        expect(res.diagnostics).toEqual([]);
        expect(res.jsCode).toContain('__sl_track');
        expect(res.sourceMapText).toBeTruthy();
        expect(res.callSiteLiterals.some((c) => c.callee === '$slider')).toBe(
            true,
        );
        client.close(uri);
    });

    test('auto-recovers cleanly when tsc child process is killed mid-session', async () => {
        const uri = 'file:///patch-crash.sl';
        client.open(uri, 'kick: $saw(220)', 1);

        const pidBefore = client.server.bridge.pid;
        expect(pidBefore).toBeDefined();
        process.kill(pidBefore!, 'SIGKILL');

        // Wait briefly for backoff restart (100ms) and verify next request succeeds
        await new Promise((r) => setTimeout(r, 400));
        const diags = await client.request<{ items: Diagnostic[] }>(
            'textDocument/diagnostic',
            { textDocument: { uri } },
        );
        expect(diags.items).toEqual([]);
        expect(client.server.bridge.pid).not.toBe(pidBefore);
        client.close(uri);
    });
});
