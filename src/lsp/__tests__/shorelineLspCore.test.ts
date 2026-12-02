import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type {
    CompletionList,
    Diagnostic,
    DocumentHighlight,
    DocumentSymbol,
    Hover,
    Location,
    LocationLink,
    WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import { createLspTestClient, type LspTestClient } from './lspTestHarness';

let client: LspTestClient;

beforeAll(async () => {
    client = await createLspTestClient();
    client.server.updateMidiDevices(['IAC Driver Bus 1', 'KeyStep 37']);
    client.server.updateAssets([
        { kind: 'wav', path: '/samples/kick.wav' },
        { kind: 'wav', path: 'builtin/irs/hall.wav' },
    ]);
}, 30_000);

afterAll(async () => {
    await client.dispose();
});

async function diagnosticsFor(
    uri: string,
    text: string,
): Promise<Diagnostic[]> {
    client.open(uri, text, 1);
    const res = await client.request<{ items: Diagnostic[] }>(
        'textDocument/diagnostic',
        { textDocument: { uri } },
    );
    client.close(uri);
    return res.items;
}

describe('shoreline-lsp core protocol against real tsc 7.1', () => {
    const workedPatch = [
        'const KEY = (octave?: number) => `a${octave}(dorian)`',
        '$setTempo(130)',
        '',
        'kick: $tr909.kick($`0 0 0 <0!3 [0 0]>`)',
        'bass$sc: $saw(seq := $`<0 4 9 2>`.scale(KEY(1))).amp($perc(seq))',
        'sc: $group().comp({ sidechain: kick }).track({ gain: 4.7 })',
        'verb: $bus().plate()',
        'lead: $sine(seq).track({ sends: [verb, 2] })',
    ].join('\n');

    test('worked example patch has zero type or Shoreline diagnostics', async () => {
        const items = await diagnosticsFor(
            'file:///patch-worked.sl',
            workedPatch,
        );
        expect(items).toEqual([]);
    });

    test('enforces erasableSyntaxOnly and noImplicitAny:false', async () => {
        const enumDiags = await diagnosticsFor(
            'file:///patch-enum.sl',
            'enum Mode { A, B }\nconst x = Mode.A',
        );
        const msg = (d: Diagnostic) =>
            typeof d.message === 'string' ? d.message : d.message.value;
        expect(enumDiags.some((d) => /erasable|enum/i.test(msg(d)))).toBe(true);

        const untypedParamDiags = await diagnosticsFor(
            'file:///patch-no-implicit-any.sl',
            'const fn = (x) => $saw(x)\nkick: fn(220)',
        );
        expect(untypedParamDiags).toEqual([]);
    });

    test('reports Shoreline semantic errors (global shadow, soloed bus, bus-in-group, non-group suffix, track assign)', async () => {
        const cases: [string, RegExp][] = [
            ['console: $sine(220)', /already taken/i],
            ['S_verb: $bus().plate()', /bus cannot be soloed/i],
            [
                'sc: $group()\nverb$sc: $bus().plate()',
                /bus cannot play into a group/i,
            ],
            ['kick: $saw(110)\nbass$kick: $saw(220)', /not a group/i],
            [
                'kick: $saw(110)\nkick = $sine(220)',
                /Cannot assign to track 'kick'/,
            ],
            ["kick: $tr909.kick($'0 0')", /backticks/i],
        ];
        for (let i = 0; i < cases.length; i++) {
            const [src, pattern] = cases[i];
            const items = await diagnosticsFor(`file:///err-${i}.sl`, src);
            const msg = (d: Diagnostic) =>
                typeof d.message === 'string' ? d.message : d.message.value;
            expect(
                items.some((d) => pattern.test(msg(d))),
                `expected ${pattern} in ${JSON.stringify(items)} for:\n${src}`,
            ).toBe(true);
            for (const d of items) {
                expect(msg(d)).not.toMatch(/__sl_|__SlTap/);
            }
        }
    });

    test('provides completions for modules, chain methods, MIDI, assets, $group, with no internals', async () => {
        const uri = 'file:///patch-comp.sl';
        const src = [
            'sc: $group()',
            'kick: $saw(220).',
            'm: $midiCV({ device: "" })',
            'w: $wav("/samples/")',
            'bass$s',
        ].join('\n');
        client.open(uri, src, 1);

        // Chain method completion on `$saw(220).`
        const chainComp = await client.request<CompletionList>(
            'textDocument/completion',
            {
                position: { character: 16, line: 1 },
                textDocument: { uri },
            },
        );
        expect(chainComp.items.some((i) => i.label === 'lpf')).toBe(true);
        expect(chainComp.items.some((i) => i.label.startsWith('__sl_'))).toBe(
            false,
        );

        // MIDI device completion
        const midiComp = await client.request<CompletionList>(
            'textDocument/completion',
            {
                position: { character: 22, line: 2 },
                textDocument: { uri },
            },
        );
        expect(midiComp.items.map((i) => i.label)).toContain('KeyStep 37');

        // Asset completion
        const assetComp = await client.request<CompletionList>(
            'textDocument/completion',
            {
                position: { character: 15, line: 3 },
                textDocument: { uri },
            },
        );
        expect(assetComp.items.map((i) => i.label)).toContain(
            '/samples/kick.wav',
        );

        // Track `$group` suffix completion
        const groupComp = await client.request<CompletionList>(
            'textDocument/completion',
            {
                position: { character: 6, line: 4 },
                textDocument: { uri },
            },
        );
        expect(groupComp.items.map((i) => i.label)).toContain('sc');

        client.close(uri);
    });

    test('hover rewrites links & quote style, and definition opens shoreline-docs-page for DSL names', async () => {
        const uri = 'file:///patch-nav.sl';
        client.open(uri, workedPatch, 1);
        const lines = new LineIndex(workedPatch);

        // Hover on `$saw`
        const sawPos = lines.positionAt(workedPatch.indexOf('$saw') + 1);
        const hover = await client.request<Hover | null>('textDocument/hover', {
            position: sawPos,
            textDocument: { uri },
        });
        expect(hover).not.toBeNull();
        const hoverVal =
            typeof hover!.contents === 'object' && 'value' in hover!.contents
                ? hover!.contents.value
                : '';
        expect(hoverVal).toContain('$saw');
        expect(hoverVal).not.toContain('__SlTap');

        // Go-to-definition on `$tr909.kick` -> `shoreline-docs-page:`
        const kickFnPos = lines.positionAt(
            workedPatch.indexOf('$tr909.kick') + 8,
        );
        const defs = await client.request<LocationLink[]>(
            'textDocument/definition',
            { position: kickFnPos, textDocument: { uri } },
        );
        expect(defs.length).toBeGreaterThan(0);
        expect(defs[0].targetUri).toMatch(/^shoreline-docs-page:\/\/\//);

        // Go-to-definition on `$sc` group suffix -> `sc:` track label
        const suffixPos = lines.positionAt(workedPatch.indexOf('$sc:') + 1);
        const groupDefs = await client.request<LocationLink[]>(
            'textDocument/definition',
            { position: suffixPos, textDocument: { uri } },
        );
        expect(groupDefs.length).toBe(1);
        expect(groupDefs[0].targetUri).toBe(uri);
        expect(groupDefs[0].targetSelectionRange.start.line).toBe(5);

        client.close(uri);
    });

    test('references, highlights, symbols, and rename work across tracks, $group suffix, and :=', async () => {
        const uri = 'file:///patch-rename.sl';
        const src = [
            'S_sc: $group()',
            'bass$sc: $saw(seq := $`c2 e2`).amp($perc(seq))',
            'lead: $sine(seq).comp({ sidechain: sc })',
        ].join('\n');
        client.open(uri, src, 1);
        const lines = new LineIndex(src);

        // Document symbols include tracks and `seq`, zero `__sl_*`
        const syms = await client.request<DocumentSymbol[]>(
            'textDocument/documentSymbol',
            { textDocument: { uri } },
        );
        const symNames = syms.map((s) => s.name);
        expect(symNames).toContain('sc');
        expect(symNames).toContain('bass');
        expect(symNames).toContain('seq');
        expect(symNames.some((n) => n.startsWith('__sl_'))).toBe(false);

        // References & highlights on `seq` (deduplicated)
        const seqUse = lines.positionAt(src.indexOf('$perc(seq)') + 6);
        const refs = await client.request<Location[]>(
            'textDocument/references',
            {
                context: { includeDeclaration: true },
                position: seqUse,
                textDocument: { uri },
            },
        );
        expect(refs.length).toBe(3);

        const highlights = await client.request<DocumentHighlight[]>(
            'textDocument/documentHighlight',
            { position: seqUse, textDocument: { uri } },
        );
        expect(highlights.length).toBe(3);

        // Rename `sc` from its `S_` prefix updates declaration, `$sc` suffix, and `sidechain: sc`!
        const prefixPos = { character: 0, line: 0 };
        const prep = await client.request<{ placeholder: string } | null>(
            'textDocument/prepareRename',
            { position: prefixPos, textDocument: { uri } },
        );
        expect(prep?.placeholder).toBe('sc');

        const renameEdit = await client.request<WorkspaceEdit | null>(
            'textDocument/rename',
            {
                newName: 'bus_group',
                position: prefixPos,
                textDocument: { uri },
            },
        );
        expect(renameEdit?.documentChanges?.length).toBe(1);
        const edits = (
            renameEdit!.documentChanges![0] as { edits: { newText: string }[] }
        ).edits;
        expect(edits.length).toBe(3);
        expect(edits.every((e) => e.newText === 'bus_group')).toBe(true);

        // Invalid track name refused
        await expect(
            client.request('textDocument/rename', {
                newName: '_bad',
                position: prefixPos,
                textDocument: { uri },
            }),
        ).rejects.toThrow(/cannot start with _/i);

        client.close(uri);
    });
});
