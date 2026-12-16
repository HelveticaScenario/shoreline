import {
    CodeActionTriggerKind,
    DiagnosticSeverity,
    type CodeAction,
    type CompletionList,
    type Hover,
    type SemanticTokens,
    type TextEdit,
    type WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    applyEdits,
    createLspTestClient,
    type LspTestClient,
} from './lspTestHarness';

function editsOf(edit: WorkspaceEdit | undefined): TextEdit[] {
    return (edit?.documentChanges ?? []).flatMap((change) =>
        'edits' in change ? (change.edits as TextEdit[]) : [],
    );
}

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
        // Void side-effect binding ~tempo produces no TS6133 hint; zero diagnostics overall.
        expect(diags).toEqual([]);
    });

    it('suppresses TS6133 on void ~ bindings while keeping unused hints on non-void ~ bindings', async () => {
        const uri = 'file:///workspace/void-hints.sl2.mts';
        const text = [
            '~tempo: $setTempo(78)',
            '~mainGain: $setMainGain(5)',
            '~groove: $setGroove($swing(0.55))',
            '~unused: 42',
            'lead: $saw("c3")',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        expect(diags).toHaveLength(1);
        expect(diags[0].severity).toBe(DiagnosticSeverity.Hint);
        expect(Number(diags[0].code)).toBe(6133);
        expect(diags[0].range.start.line).toBe(3);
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

    it('shows ~name in hover, completes ~bindings (including indented lines in blocks with type details), and renames ~name', async () => {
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

        // Completions after typing `~` inside a call and on an indented line inside `{ ... }`
        const compUri = 'file:///workspace/comp.sl2.mts';
        const compText = ['~g: 1', '~seq: 2', 'lead: {', '    ~', '}'].join(
            '\n',
        );
        client.open(compUri, compText);
        const completions = await client.request<CompletionList>(
            'textDocument/completion',
            {
                context: { triggerCharacter: '~', triggerKind: 2 },
                position: { character: 5, line: 3 },
                textDocument: { uri: compUri },
            },
        );
        expect(completions.items.map((i) => i.label)).toEqual(['~g', '~seq']);
        expect(completions.items[0].detail).toContain('~g:');

        // Top-level column 0 `~` is a new declaration, not a completion of existing `~` names
        const declUri = 'file:///workspace/comp-decl.sl2.mts';
        client.open(declUri, '~g: 1\n~');
        const declCompletions = await client.request<CompletionList>(
            'textDocument/completion',
            {
                context: { triggerCharacter: '~', triggerKind: 2 },
                position: { character: 1, line: 1 },
                textDocument: { uri: declUri },
            },
        );
        expect(declCompletions.items.some((i) => i.label === '~g')).toBe(false);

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
        const renamed = applyEdits(text, editsOf(renameEdit!));
        expect(renamed).toBe(
            [
                '~swing: $groove({ timing: [0, 0.3], grid: 8 })',
                '~seq: $`c4 e4`.groove(~swing)',
                'lead: $saw(~seq)',
            ].join('\n'),
        );
    });

    it('offers spelling quick-fixes for misspelt ~name and missing ~ prefix', async () => {
        const uri = 'file:///workspace/spelling.sl2.mts';
        const text = [
            '~groove: $groove({ timing: [0, 0.3], grid: 8 })',
            'lead: $saw($`c4 e4`.groove(~groov))',
            'bass: $saw($`c2 e2`.groove(groove))',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);

        const tildeTypo = diags.find((d) => d.range.start.line === 1)!;
        expect(tildeTypo).toBeDefined();
        const tildeActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [tildeTypo] },
                range: tildeTypo.range,
                textDocument: { uri },
            },
        );
        const fixTilde = tildeActions.find(
            (a) => a.title === "Change spelling to '~groove'",
        );
        expect(fixTilde).toBeDefined();
        expect(applyEdits(text, editsOf(fixTilde!.edit))).toContain(
            '.groove(~groove))',
        );

        const missingTilde = diags.find((d) => d.range.start.line === 2)!;
        expect(missingTilde).toBeDefined();
        const missingActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: { diagnostics: [missingTilde] },
                range: missingTilde.range,
                textDocument: { uri },
            },
        );
        const fixMissing = missingActions.find(
            (a) => a.title === "Change spelling to '~groove'",
        );
        expect(fixMissing).toBeDefined();
        expect(applyEdits(text, editsOf(fixMissing!.edit))).toContain(
            '.groove(~groove))',
        );
    });

    it('supports inline variable refactor for ~name: bindings and block-local consts in .sl2', async () => {
        const uri = 'file:///workspace/inline.sl2.mts';
        const text = [
            "~freq: 'c4'",
            'lead: {',
            '    const cut = 800',
            '    $saw(~freq).lpf(cut)',
            '}',
        ].join('\n');
        client.open(uri, text);

        // Inline ~freq from its declaration label
        const inlineValueActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.inline.variable'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: 2, line: 0 },
                    start: { character: 2, line: 0 },
                },
                textDocument: { uri },
            },
        );
        expect(inlineValueActions).toHaveLength(1);
        expect(inlineValueActions[0].title).toBe("Inline variable '~freq'");
        const afterValueInline = applyEdits(
            text,
            editsOf(inlineValueActions[0].edit),
        );
        expect(afterValueInline).not.toContain('~freq');
        expect(afterValueInline).toContain("$saw('c4').lpf(cut)");

        // Inline block-local const cut
        const inlineConstActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.inline.variable'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: 11, line: 2 },
                    start: { character: 11, line: 2 },
                },
                textDocument: { uri },
            },
        );
        expect(inlineConstActions).toHaveLength(1);
        const afterConstInline = applyEdits(
            text,
            editsOf(inlineConstActions[0].edit),
        );
        expect(afterConstInline).not.toContain('const cut');
        expect(afterConstInline).toContain('$saw(~freq).lpf(800)');
    });

    it('extracts top-level constants and functions as ~name: bindings in .sl2', async () => {
        const uri = 'file:///workspace/extract.sl2.mts';
        const text = "lead: $saw('c4').lpf(800)\n";
        client.open(uri, text);
        const start = text.indexOf("$saw('c4')");
        const end = start + "$saw('c4')".length;
        const actions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.extract'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: end, line: 0 },
                    start: { character: start, line: 0 },
                },
                textDocument: { uri },
            },
        );
        const extractConst = actions.find(
            (a) => a.kind === 'refactor.extract.constant',
        );
        expect(extractConst).toBeDefined();
        const afterConst = applyEdits(text, editsOf(extractConst!.edit));
        expect(afterConst).toContain("~extracted: $saw('c4')");
        expect(afterConst).toContain('lead: ~extracted.lpf(800)');

        const extractFn = actions.find(
            (a) => a.kind === 'refactor.extract.function',
        );
        expect(extractFn).toBeDefined();
        const afterFn = applyEdits(text, editsOf(extractFn!.edit));
        expect(afterFn).toContain("~extractedFn: () => $saw('c4')");
        expect(afterFn).toContain('lead: ~extractedFn().lpf(800)');
    });

    it('emits semantic tokens for ~name declarations and references in .sl2, and none in .sl', async () => {
        const sl2Uri = 'file:///workspace/tokens.sl2.mts';
        client.open(sl2Uri, '~g: 1\nlead: $saw(~g)');
        const sl2Tokens = await client.request<SemanticTokens>(
            'textDocument/semanticTokens/full',
            { textDocument: { uri: sl2Uri } },
        );
        // Two tokens: `~g` declaration (line 0, col 0, len 2, mod 3) and `~g` ref (line 1, col 11, len 2, mod 2)
        expect(sl2Tokens.data).toEqual([0, 0, 2, 0, 3, 1, 11, 2, 0, 2]);

        const slUri = 'file:///workspace/tokens.sl.mts';
        client.open(slUri, 'const x = ~1\nlead: $saw(x)');
        const slTokens = await client.request<SemanticTokens>(
            'textDocument/semanticTokens/full',
            { textDocument: { uri: slUri } },
        );
        expect(slTokens.data).toEqual([]);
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
