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

    it('type-checks top-level const bindings, void global calls, types, interfaces, and new pattern methods', async () => {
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
            'const base: Cutoff = 400',
            'const config: VoiceConfig = { cutoff: base * 2 }',
            'const osc = $saw(shifted)',
            'bass: osc.lpf(config.cutoff)',
            'melody: $sine(seq).amp($adsr(seq)).amp(seq._velocity)',
        ].join('\n');
        client.open(uri, text);
        const diags = await client.diagnostics(uri);
        expect(diags).toEqual([]);
    });

    it('reports type errors on non-void top-level global calls, explicit id, and leaked := while allowing $cycle, .cycle(), top-level let, and destructuring', async () => {
        const uri = 'file:///workspace/errors.sl2.mts';
        const text = [
            '$saw("c2")',
            'let x = 42',
            'const [a, b] = [1, 2]',
            'const goodCycle = $cycle($`c4 e4`, { ribbon: [0, 2] })',
            'const goodMethod = $`c4 e4`.cycle({ ribbon: [0, 2] })',
            'cycleTrack: $saw(goodCycle).add($sine(goodMethod))',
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
        // let and destructuring const at top level are valid and do not report SL1004
        expect(
            diags.some((d) => d.range.start.line === 1 && d.code === 'SL1004'),
        ).toBe(false);
        expect(
            diags.some((d) => d.range.start.line === 2 && d.code === 'SL1004'),
        ).toBe(false);
        // $cycle and .cycle() are valid with zero diagnostics on lines 3 and 4
        expect(diags.filter((d) => d.range.start.line === 3)).toEqual([]);
        expect(diags.filter((d) => d.range.start.line === 4)).toEqual([]);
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

        // Inline variable refactor for top-level const
        const inlineUri = 'file:///workspace/inline.sl2.mts';
        const inlineText = [
            "const freq = 'c4'",
            'const cut = 800',
            'lead: $saw(freq).lpf(cut)',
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
        const text = '$setTempo( 128 )\nconst a=1\nconst x=a+2\nbass:$saw(x)';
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
        expect(formatted).toContain('const x = a + 2');
        expect(formatted).toContain('bass: $saw(x)');
    });

    it('compiles patches with dialect metadata via LSP', async () => {
        const uri = 'file:///workspace/run.sl.mts';
        const text = '$setTempo(120)\nconst mel = $`c4 e4`\nlead: $saw(mel)';
        const result = await client.compile(text, uri);
        expect(result.status).toBe('ok');
        if (result.status === 'ok') {
            expect(result.compiled.dialect).toBe('sl');
            expect(result.compiled.jsCode).toContain('__sl_in');
            expect(result.compiled.jsCode).toContain('__sl_void');
        }
    });

    it('provides control quick fixes in .sl within the LSP session', async () => {
        const slUri = 'file:///workspace/ctrl-fix.sl.mts';
        const slText = "lead: $saw($c('a3'))\n";
        client.open(slUri, slText);

        const pos = { character: 16, line: 0 };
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

    it('emits accurate inlay hints for const bindings without bogus .mono()', async () => {
        const uri = 'file:///workspace/hints.sl2.mts';
        const text = [
            'const seq = $`c4 e4`',
            'const p = 0.5',
            'const osc = $saw(seq)',
            'lead: osc.lpf(p)',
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

        // Broken dot-completion `seq.` offers pattern methods including `cycle`, `groove`, `velocity`, `lanes`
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
        expect(dotLabels).toContain('cycle');
        expect(dotLabels).toContain('groove');
        expect(dotLabels).toContain('velocity');
        expect(dotLabels).toContain('lanes');
    });

    it('emits pattern .groove and .velocity output resolution and mono-fold hints', async () => {
        const labelOf = (h: InlayHint) =>
            typeof h.label === 'string'
                ? h.label
                : h.label.map((p) => p.value).join('');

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

    it('checks $cycle void diagnostics, id rejection, kit.cycle go-to-def, and $cycle signature help', async () => {
        const diagUri = 'file:///workspace/cycle-diags.sl2.mts';
        const diagText = [
            '$cycle($`c4`)',
            "const badCycleId = $cycle($`c4`, { id: 'x' })",
        ].join('\n');
        client.open(diagUri, diagText);
        const diags = await client.diagnostics(diagUri);
        expect(
            diags.some(
                (d) =>
                    d.range.start.line === 0 &&
                    typeof d.message === 'string' &&
                    d.message.includes("instead of 'void'"),
            ),
        ).toBe(true);
        expect(
            diags.some(
                (d) =>
                    d.range.start.line === 1 &&
                    typeof d.message === 'string' &&
                    d.message.includes("'id'"),
            ),
        ).toBe(true);

        const kitUri = 'file:///workspace/kit-cycle-def.sl2.mts';
        const kitText = [
            'const kit = $`bd sd`.kit()',
            'kick: $tr808.kick(kit.cycle().k.bd)',
            'lead: $saw($cycle($`c4`, ))',
        ].join('\n');
        client.open(kitUri, kitText);

        // Go-to-Definition on kit.cycle opens $cycle docs
        const defs = await client.request<LocationLink[]>(
            'textDocument/definition',
            {
                position: {
                    character: kitText.split('\n')[1].indexOf('cycle') + 1,
                    line: 1,
                },
                textDocument: { uri: kitUri },
            },
        );
        expect(defs[0]?.targetUri).toContain('shoreline-docs-page:');
        expect(defs[0]?.targetUri).toContain('%24cycle');

        // Signature help on $cycle(
        const sigHelp = await client.request<SignatureHelp | null>(
            'textDocument/signatureHelp',
            {
                position: {
                    character: kitText.split('\n')[2].indexOf('$cycle(') + 7,
                    line: 2,
                },
                textDocument: { uri: kitUri },
            },
        );
        expect(sigHelp).not.toBeNull();
        expect(
            sigHelp!.signatures.some((s) => s.label.includes('$cycle')),
        ).toBe(true);
    });
});
