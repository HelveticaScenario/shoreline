import {
    CodeActionTriggerKind,
    type CodeAction,
    type CompletionList,
    type DocumentSymbol,
    type Hover,
    type InlayHint,
    type LocationLink,
    type SignatureHelp,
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

    it('type-checks top-level const bindings, void global calls, types, interfaces, anonymous blocks, and new pattern methods', async () => {
        const uri = 'file:///workspace/valid.sl2.mts';
        const text = [
            'type Cutoff = number',
            'interface VoiceConfig { cutoff: Cutoff }',
            '$setTempo(124)',
            '$setMainGain(5)',
            '$setGroove($swing(0.55))',
            'console.log("ready")',
            'const g = $groove({ timing: [0, 0.3], velocity: [1, 0.6], grid: 8 })',
            'const seq = $`c4 e4 g4 c5 g4 e4 c4 g3`.groove(g).velocity(g._velocity).lanes(2).ribbon(0, 2)',
            'const shifted = seq.trans("12")',
            'const config: VoiceConfig = {',
            '  const base: Cutoff = 400',
            '  { cutoff: base * 2 }',
            '}',
            'bass: {',
            '  const osc = $saw(shifted)',
            '  osc.lpf(config.cutoff)',
            '}',
            'melody: $sine(seq).amp($adsr(seq)).amp(seq._velocity)',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        expect(diags).toEqual([]);
    });

    it('reports type errors on non-void top-level global calls, disallowed top-level statements, $cycle, .cycle, explicit id, and leaked :=', async () => {
        const uri = 'file:///workspace/errors.sl2.mts';
        const text = [
            '$saw("c2")',
            'let x = 42',
            'const [a, b] = [1, 2]',
            'const badCycle = $cycle($`c4 e4`)',
            'const badMethod = $`c4 e4`.cycle()',
            'const badId = $saw("c2", { id: "foo" })',
            'bass: $saw(seq := $`c2 e2`).amp($perc(seq))',
            'lead: $sine(seq)',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        const messages = diags.map((d) =>
            typeof d.message === 'string' ? d.message : d.message.value,
        );
        expect(JSON.stringify(diags)).not.toMatch(/__sl_/);
        // Non-void global call at line 0 reports reworded void-return diagnostic
        expect(
            diags.some(
                (d) =>
                    d.range.start.line === 0 &&
                    typeof d.message === 'string' &&
                    d.message.includes("instead of 'void'"),
            ),
        ).toBe(true);
        // let and destructuring const at top level report SL1004
        expect(
            diags.some((d) => d.range.start.line === 1 && d.code === 'SL1004'),
        ).toBe(true);
        expect(
            diags.some((d) => d.range.start.line === 2 && d.code === 'SL1004'),
        ).toBe(true);
        expect(messages.some((m) => m.includes('$cycle'))).toBe(true);
        expect(messages.some((m) => m.includes('cycle'))).toBe(true);
        expect(messages.some((m) => m.includes("'id'"))).toBe(true);
        expect(messages.some((m) => m.includes("'seq'"))).toBe(true);

        // Parenthesized top-level non-void call also gets the reworded diagnostic
        const parenUri = 'file:///workspace/paren-void.sl2.mts';
        client.open(parenUri, '($saw("c2"))\n');
        const parenDiags = await client.diagnostics(parenUri);
        expect(
            parenDiags.some(
                (d) =>
                    typeof d.message === 'string' &&
                    d.message.includes("instead of 'void'"),
            ),
        ).toBe(true);
    });

    it('supports hover, rename, and inline variable refactor for const bindings in .sl2', async () => {
        const uri = 'file:///workspace/features.sl2.mts';
        const text = [
            'const g = $groove({ timing: [0, 0.3], grid: 8 })',
            'const seq = $`c4 e4`.groove(g)',
            'lead: $saw(seq)',
        ].join('\n');
        client.open(uri, text);

        // Hover on `g` inside `.groove(g)`
        const hover = await client.request<Hover | null>('textDocument/hover', {
            position: { character: 28, line: 1 },
            textDocument: { uri },
        });
        expect(hover).not.toBeNull();
        const hoverText =
            typeof hover!.contents === 'string'
                ? hover!.contents
                : 'value' in hover!.contents
                  ? hover!.contents.value
                  : '';
        expect(hoverText).toContain('const g');

        // Rename `g` -> `swing`
        const renameEdit = await client.request<WorkspaceEdit | null>(
            'textDocument/rename',
            {
                newName: 'swing',
                position: { character: 28, line: 1 },
                textDocument: { uri },
            },
        );
        expect(renameEdit).not.toBeNull();
        const renamed = applyEdits(text, editsOf(renameEdit!));
        expect(renamed).toBe(
            [
                'const swing = $groove({ timing: [0, 0.3], grid: 8 })',
                'const seq = $`c4 e4`.groove(swing)',
                'lead: $saw(seq)',
            ].join('\n'),
        );

        // Inline variable refactor for top-level const and block-local const
        const inlineUri = 'file:///workspace/inline.sl2.mts';
        const inlineText = [
            "const freq = 'c4'",
            'lead: {',
            '    const cut = 800',
            '    $saw(freq).lpf(cut)',
            '}',
        ].join('\n');
        client.open(inlineUri, inlineText);
        const inlineActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.inline.variable'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: 8, line: 0 },
                    start: { character: 8, line: 0 },
                },
                textDocument: { uri: inlineUri },
            },
        );
        expect(inlineActions).toHaveLength(1);
        const afterInline = applyEdits(
            inlineText,
            editsOf(inlineActions[0].edit),
        );
        expect(afterInline).not.toContain('const freq');
        expect(afterInline).toContain("$saw('c4').lpf(cut)");
    });

    it('extracts top-level constants as const and top-level functions as const arrow functions in .sl2', async () => {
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
        expect(afterConst).toContain("const extracted = $saw('c4')");
        expect(afterConst).toContain('lead: extracted.lpf(800)');

        const extractFn = actions.find(
            (a) => a.kind === 'refactor.extract.function',
        );
        expect(extractFn).toBeDefined();
        const afterFn = applyEdits(text, editsOf(extractFn!.edit));
        expect(afterFn).toContain("const extractedFn = () => $saw('c4')");
        expect(afterFn).toContain('lead: extractedFn().lpf(800)');
    });

    it('formats .sl2 documents via LSP textDocument/formatting', async () => {
        const uri = 'file:///workspace/format.sl2.mts';
        const text = '$setTempo( 128 )\nconst x={const a=1;a+2}\nbass:$saw(x)';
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
        expect(formatted).toContain('$setTempo(128)');
        expect(formatted).toContain('const x = {');
        expect(formatted).toContain('bass: $saw(x)');
    });

    it('compiles .sl2 patches with dialect metadata via LSP', async () => {
        const uri = 'file:///workspace/run.sl2.mts';
        const text = '$setTempo(120)\nconst mel = $`c4 e4`\nlead: $saw(mel)';
        const result = await client.compile(text, uri);
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
            expect(result.compiled.dialect).toBe('sl2');
            expect(result.compiled.jsCode).toContain('__sl_in');
            expect(result.compiled.jsCode).toContain('__sl_void');
        }
    });

    it('checks .sl patches under .sl2 rules and offers a legacy migration quick fix', async () => {
        const uri = 'file:///workspace/legacy.sl.mts';
        const text = ['let root = "c3"', 'lead: $saw(root)'].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        expect(diags.some((d) => d.code === 'SL1004')).toBe(true);
        const actions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: diags,
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: diags[0].range,
                textDocument: { uri },
            },
        );
        const migration = actions.find(
            (a) => a.title === 'Migrate legacy patch to .sl2',
        );
        expect(migration).toBeDefined();
        const docChange = migration?.edit?.documentChanges?.[0] as
            | { edits?: { newText: string }[] }
            | undefined;
        const edited = docChange?.edits?.[0]?.newText ?? '';
        expect(edited).toContain('const root = "c3"');
    });

    it('provides control quick fixes in both .sl and .sl2 within the same LSP session', async () => {
        const slUri = 'file:///workspace/ctrl-fix.sl.mts';
        const slText = "lead: $saw($c('a3'))\n";
        client.open(slUri, slText);

        const sl2Uri = 'file:///workspace/ctrl-fix.sl2.mts';
        const sl2Text = "lead: $saw($c('a3'))\n";
        client.open(sl2Uri, sl2Text);

        const pos = { character: 16, line: 0 };
        const sl2Actions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: { end: pos, start: pos },
                textDocument: { uri: sl2Uri },
            },
        );
        expect(
            sl2Actions.some((a) =>
                a.title.includes("Replace $c('a3') with a note $slider"),
            ),
        ).toBe(true);

        const slActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: { end: pos, start: pos },
                textDocument: { uri: slUri },
            },
        );
        expect(
            slActions.some((a) =>
                a.title.includes("Replace $c('a3') with a note $slider"),
            ),
        ).toBe(true);
    });

    it('emits accurate inlay hints for const bindings and BlockExpressions without bogus .mono()', async () => {
        const uri = 'file:///workspace/hints.sl2.mts';
        const text = [
            'const seq = $`c4 e4`',
            'const p = 0.5',
            'const osc = $saw(seq)',
            'lead: { osc.lpf(p) }',
        ].join('\n');
        client.open(uri, text);
        const hints = await client.request<InlayHint[]>(
            'textDocument/inlayHint',
            {
                range: {
                    end: { character: 0, line: 4 },
                    start: { character: 0, line: 0 },
                },
                textDocument: { uri },
            },
        );
        const labels = hints.map((h) =>
            typeof h.label === 'string'
                ? h.label
                : h.label.map((p) => p.value).join(''),
        );
        expect(labels).toContain('._cv');
        expect(labels).not.toContain('.mono()');
    });

    it('supports signature help, documentSymbol, go-to-definition docs, broken dot completion, and experimental badges in .sl2', async () => {
        const uri = 'file:///workspace/parity.sl2.mts';
        const text = [
            'const makeVoice = (pitch: string, cutoff: number) => $saw(pitch).lpf(cutoff)',
            'const seq = $`c4 e4`.fast(2)',
            'lead: makeVoice("c4", 800).mi.chorus()',
            'fx: $comp($saw("c2"))',
        ].join('\n');
        client.open(uri, text);

        // Signature help on makeVoice("c4", |)
        const sigHelp = await client.request<SignatureHelp | null>(
            'textDocument/signatureHelp',
            {
                position: { character: 22, line: 2 },
                textDocument: { uri },
            },
        );
        expect(sigHelp).not.toBeNull();
        expect(sigHelp!.signatures[0]?.label).toContain('makeVoice(');

        // Document symbols include makeVoice, seq, and lead
        const symbols = await client.request<DocumentSymbol[]>(
            'textDocument/documentSymbol',
            { textDocument: { uri } },
        );
        const names = symbols.map((s) => s.name);
        expect(names).toContain('makeVoice');
        expect(names).toContain('seq');
        expect(names).toContain('lead');

        // Go-to-Definition on .lpf, .mi.chorus, and .fast resolves to Docs pages
        const defAt = (line: number, character: number) =>
            client.request<LocationLink[]>('textDocument/definition', {
                position: { character, line },
                textDocument: { uri },
            });
        expect(
            (await defAt(0, text.split('\n')[0].indexOf('lpf') + 1))[0]
                ?.targetUri,
        ).toContain('shoreline-docs-page:');
        expect(
            (await defAt(1, text.split('\n')[1].indexOf('fast') + 1))[0]
                ?.targetUri,
        ).toContain('shoreline-docs-page:');
        expect(
            (await defAt(2, text.split('\n')[2].indexOf('chorus') + 1))[0]
                ?.targetUri,
        ).toContain('shoreline-docs-page:');

        // Experimental module completion badge works in .sl2
        const badgeUri = 'file:///workspace/badge.sl2.mts';
        client.open(badgeUri, 'lead: $c');
        const comps = await client.request<CompletionList>(
            'textDocument/completion',
            {
                position: { character: 8, line: 0 },
                textDocument: { uri: badgeUri },
            },
        );
        const compItem = comps.items.find((i) => i.label === '$comp');
        expect(compItem?.labelDetails?.description).toBe('experimental');

        // Broken dot-completion `seq.` offers .sl2 pattern methods and not `cycle`
        const dotUri = 'file:///workspace/broken-dot.sl2.mts';
        client.open(dotUri, 'const seq = $`c4 e4`\nlead: seq.');
        const dotComps = await client.request<CompletionList>(
            'textDocument/completion',
            {
                context: { triggerCharacter: '.', triggerKind: 2 },
                position: { character: 10, line: 1 },
                textDocument: { uri: dotUri },
            },
        );
        const dotLabels = dotComps.items.map((i) => i.label);
        expect(dotLabels).toContain('groove');
        expect(dotLabels).toContain('velocity');
        expect(dotLabels).toContain('lanes');
        expect(dotLabels).not.toContain('cycle');
    });

    it('handles BlockExpression extract refactors and BlockExpression-leading inlay hints in .sl2', async () => {
        const uri = 'file:///workspace/extract-edge.sl2.mts';
        const text = [
            'const val = 42;',
            'lead: {',
            '    const a = 1',
            '    $saw("c3").amp(a)',
            '}',
        ].join('\n');
        client.open(uri, text);

        // Extract final return expression of BlockExpression -> keeps `extracted` as tail return value
        const tailStart = text.split('\n')[3].indexOf('$saw');
        const tailEnd = text.split('\n')[3].length;
        const tailConstActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.extract.constant'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: tailEnd, line: 3 },
                    start: { character: tailStart, line: 3 },
                },
                textDocument: { uri },
            },
        );
        expect(tailConstActions).toHaveLength(1);
        const afterTail = applyEdits(text, editsOf(tailConstActions[0].edit));
        expect(afterTail).toContain("const extracted = $saw('c3').amp(a)");
        expect(afterTail).toMatch(/extracted\n\}/);

        // Extracting a whole BlockExpression as a constant works
        const blockActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.extract.constant'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: 1, line: 4 },
                    start: { character: 6, line: 1 },
                },
                textDocument: { uri },
            },
        );
        expect(blockActions).toHaveLength(1);
        const afterBlock = applyEdits(text, editsOf(blockActions[0].edit));
        expect(afterBlock).toContain('const extracted = {');
        expect(afterBlock).toContain('lead: extracted');

        // Extract-to-function on statements ending in BlockExpression's tail does NOT drop return value
        const tailFnActions = await client.request<CodeAction[]>(
            'textDocument/codeAction',
            {
                context: {
                    diagnostics: [],
                    only: ['refactor.extract.function'],
                    triggerKind: CodeActionTriggerKind.Invoked,
                },
                range: {
                    end: { character: tailEnd, line: 3 },
                    start: { character: 4, line: 2 },
                },
                textDocument: { uri },
            },
        );
        expect(tailFnActions).toEqual([]);

        // BlockExpression-leading chains get inlay hints + editable .mono()
        const blkUri = 'file:///workspace/block-chain-hints.sl2.mts';
        const blkText = [
            'lead: $saw({ const p = $`c4 e4`; p }.fast(2))',
            'bass: $enosc({ $pan($saw("c4"), 0) }.amp(0.5))',
        ].join('\n');
        client.open(blkUri, blkText);
        const blkHints = await client.request<InlayHint[]>(
            'textDocument/inlayHint',
            {
                range: {
                    end: { character: 0, line: 2 },
                    start: { character: 0, line: 0 },
                },
                textDocument: { uri: blkUri },
            },
        );
        const labelOf = (h: InlayHint) =>
            typeof h.label === 'string'
                ? h.label
                : h.label.map((p) => p.value).join('');
        expect(blkHints.some((h) => labelOf(h) === '._cv')).toBe(true);
        const monoHint = blkHints.find((h) => labelOf(h) === '.mono()');
        expect(monoHint?.textEdits?.length).toBeGreaterThan(0);

        // Pattern .groove / .velocity / .playhead emit output resolution and mono-fold hints
        const patUri = 'file:///workspace/pattern-signal-hints.sl2.mts';
        const patText = [
            'const g = $groove({ timing: [0, 0.3], grid: 8 })',
            'const st = $pan($saw("c4"), 0)',
            'lead: $saw($`c4 e4`.groove(g).velocity(st))',
        ].join('\n');
        client.open(patUri, patText);
        const patHints = await client.request<InlayHint[]>(
            'textDocument/inlayHint',
            {
                range: {
                    end: { character: 0, line: 3 },
                    start: { character: 0, line: 0 },
                },
                textDocument: { uri: patUri },
            },
        );
        const patLabels = patHints.map(labelOf);
        expect(patLabels).toContain('._offset');
        expect(patLabels).toContain('.mono()');
    });
});
