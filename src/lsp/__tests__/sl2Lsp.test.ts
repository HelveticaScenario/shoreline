import {
    DiagnosticSeverity,
    type CompletionList,
    type Hover,
    type TextEdit,
    type WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    applyEdits,
    createLspTestClient,
    type LspTestClient,
} from './lspTestHarness';

describe('.sl2 in shoreline-lsp', () => {
    let client: LspTestClient;

    beforeAll(async () => {
        client = await createLspTestClient();
    }, 30_000);

    afterAll(async () => {
        await client?.dispose();
    });

    it('type-checks ~name: bindings, ~name refs, separate namespaces, anonymous blocks, and new pattern methods', async () => {
        const uri = 'file:///workspace/valid.sl2.mts';
        const text = [
            '~tempo: $setTempo(124)',
            '~g: $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
            '~seq: $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(~g).velocity(~g._velocity).lanes(2).ribbon(0, 2)',
            '~shifted: ~seq.trans("12")',
            '~bass: {',
            '  const base = 400',
            '  base * 2',
            '}',
            'bass: {',
            '  const g = $saw(~shifted)',
            '  g.lpf(~bass)',
            '}',
            'melody: $sine(~seq).amp($adsr(~seq)).amp(~seq._velocity)',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        // Only the unread side-effect binding ~tempo may produce an unused hint; zero errors/warnings.
        const errors = diags.filter(
            (d) => d.severity !== DiagnosticSeverity.Hint,
        );
        expect(errors).toEqual([]);
        // No internal generated names should ever leak into diagnostics.
        expect(JSON.stringify(diags)).not.toMatch(/__sl_/);
    });

    it('reports type errors using ~name (never __sl_v_) for const reassignment, unknown ~ref, $cycle, .cycle, explicit id, and leaked :=', async () => {
        const uri = 'file:///workspace/errors.sl2.mts';
        const text = [
            '~x: 42',
            '~mutate: {',
            '  ~x = 99',
            '  ~x',
            '}',
            '~missing: ~doesNotExist',
            '~badCycle: $cycle($`c4 e4`)',
            '~badMethod: $`c4 e4`.cycle()',
            '~badId: $saw("c2", { id: "foo" })',
            'bass: $saw(seq := $`c2 e2`).amp($perc(seq))',
            'lead: $sine(seq)',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        const messages = diags.map((d) =>
            typeof d.message === 'string' ? d.message : d.message.value,
        );
        expect(JSON.stringify(diags)).not.toMatch(/__sl_/);
        expect(
            messages.some((m) => m.includes("'~x'") && m.includes('constant')),
        ).toBe(true);
        expect(messages.some((m) => m.includes("'~doesNotExist'"))).toBe(true);
        expect(messages.some((m) => m.includes('$cycle'))).toBe(true);
        expect(messages.some((m) => m.includes('cycle'))).toBe(true);
        expect(messages.some((m) => m.includes("'id'"))).toBe(true);
        expect(messages.some((m) => m.includes("'seq'"))).toBe(true);
    });

    it('shows ~name in hover, completes ~bindings, and renames ~name across declaration and references', async () => {
        const uri = 'file:///workspace/features.sl2.mts';
        const text = [
            '~g: $groove({ timing: [0, 0.3], grid: 8 })',
            '~seq: $`c4 e4`.groove(~g)',
            'lead: $saw(~seq)',
        ].join('\n');
        client.open(uri, text);

        // Hover on `~g` inside `.groove(~g)`
        const hover = await client.request<Hover | null>('textDocument/hover', {
            position: { character: 23, line: 1 },
            textDocument: { uri },
        });
        expect(hover).not.toBeNull();
        const hoverText =
            typeof hover!.contents === 'string'
                ? hover!.contents
                : 'value' in hover!.contents
                  ? hover!.contents.value
                  : '';
        expect(hoverText).toContain('~g');
        expect(hoverText).not.toContain('__sl_v_');

        // Completions after typing `~`
        const compUri = 'file:///workspace/comp.sl2.mts';
        client.open(compUri, '~g: 1\n~seq: 2\nlead: $saw(~)');
        const completions = await client.request<CompletionList>(
            'textDocument/completion',
            {
                context: { triggerCharacter: '~', triggerKind: 2 },
                position: { character: 12, line: 2 },
                textDocument: { uri: compUri },
            },
        );
        expect(completions.items.map((i) => i.label)).toEqual(['~g', '~seq']);

        // Rename `~g` -> `~swing`
        const renameEdit = await client.request<WorkspaceEdit | null>(
            'textDocument/rename',
            {
                newName: '~swing',
                position: { character: 23, line: 1 },
                textDocument: { uri },
            },
        );
        expect(renameEdit).not.toBeNull();
        const edits = (renameEdit!.documentChanges ?? []).flatMap((change) =>
            'edits' in change ? (change.edits as TextEdit[]) : [],
        );
        const renamed = applyEdits(text, edits);
        expect(renamed).toBe(
            [
                '~swing: $groove({ timing: [0, 0.3], grid: 8 })',
                '~seq: $`c4 e4`.groove(~swing)',
                'lead: $saw(~seq)',
            ].join('\n'),
        );
    });

    it('formats .sl2 documents via LSP textDocument/formatting', async () => {
        const uri = 'file:///workspace/format.sl2.mts';
        const text = '~x:{const a=1;a+2}\nbass:$saw(~x)';
        client.open(uri, text);
        const edits = await client.request<TextEdit[] | null>(
            'textDocument/formatting',
            {
                options: { insertSpaces: true, tabSize: 4 },
                textDocument: { uri },
            },
        );
        expect(edits).not.toBeNull();
        expect(edits!.length).toBeGreaterThan(0);
        const formatted = applyEdits(text, edits!);
        expect(formatted).toContain('~x: {');
        expect(formatted).toContain('bass: $saw(~x)');
    });

    it('compiles .sl2 patches with dialect metadata via LSP', async () => {
        const uri = 'file:///workspace/run.sl2.mts';
        const text = '~mel: $`c4 e4`\nlead: $saw(~mel)';
        const result = await client.compile(text, uri);
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
            expect(result.compiled.dialect).toBe('sl2');
            expect(result.compiled.jsCode).toContain('__sl_in');
        }
    });

    it('still type-checks .sl patches with $cycle, .cycle, explicit id, and top-level const', async () => {
        const uri = 'file:///workspace/legacy.sl.mts';
        const text = [
            'const p = $`c4 e4`',
            'lead: $saw($cycle(p, { id: "ok" }))',
            'bass: $saw(p.cycle())',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        expect(diags).toEqual([]);
    });
});
