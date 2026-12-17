import vm from 'node:vm';
import { describe, expect, test } from 'vitest';
import {
    DiagnosticSeverity,
    type CodeAction,
    type Diagnostic,
    type Range,
} from 'vscode-languageserver-protocol';
import { LineIndex } from '@shoreline/lang';
import { applyCodeAction } from './lspTestHarness';
import { client } from './sharedClient';
import { transpile } from './tscCompiler';

/** A patch, or its lines. */
export type PatchText = string | readonly string[];

export type Extraction = 'constant' | 'function';

/** What an extraction leaves; one that is left out is not offered. */
export type Extracted = { [kind in Extraction]?: PatchText };

export type Case = readonly [
    name: string,
    /** `«` and `»` mark a selection, and `¦` a cursor. */
    marked: PatchText,
    expected: Extracted,
];

const NEW_NAME = { constant: 'extracted', function: 'extractedFn' } as const;

const textOf = (patch: PatchText): string =>
    typeof patch === 'string' ? patch : patch.join('\n');

/** The text of a marked patch, and its selection. */
export function selectionIn(marked: PatchText) {
    const text = textOf(marked);
    const cursor = text.indexOf('¦');
    const start = cursor < 0 ? text.indexOf('«') : cursor;
    const end = cursor < 0 ? text.indexOf('»') - 1 : cursor;
    if (start < 0 || end < start) {
        throw new Error(`No selection in ${text}`);
    }
    const source = text.replace(/[«»¦]/g, '');
    const lines = new LineIndex(source);
    return {
        range: { end: lines.positionAt(end), start: lines.positionAt(start) },
        source,
    };
}

/** The errors, less the names they suggest, which a new name is one of. */
const errorsIn = (diagnostics: readonly Diagnostic[]): string[] =>
    diagnostics
        .filter(({ severity }) => severity !== DiagnosticSeverity.Hint)
        .map(({ message }) =>
            JSON.stringify(message).replace(/ Did you mean [^"]*/, ''),
        )
        .sort((a, b) => a.localeCompare(b));

/** The ways to extract `range` of the open patch `uri` to a `kind`. */
export function extractActions(
    uri: string,
    range: Range,
    kind: Extraction,
): Promise<CodeAction[]> {
    return client.request('textDocument/codeAction', {
        context: {
            diagnostics: [],
            only: [`refactor.extract.${kind}`],
            triggerKind: 1,
        },
        range,
        textDocument: { uri },
    });
}

let count = 0;

/**
 * The patch after each extraction that is offered. Checks that it has the same
 * errors as before, and that the rename which follows starts on the new name.
 */
async function extractions(marked: PatchText): Promise<Extracted> {
    const { range, source } = selectionIn(marked);
    const found: Extracted = {};
    for (const kind of ['constant', 'function'] as const) {
        const uri = `file:///extract-${count++}.sl`;
        client.open(uri, source);
        const before = await client.diagnostics(uri);
        const actions = await extractActions(uri, range, kind);
        expect(actions.length).toBeLessThan(2);
        for (const action of actions) {
            const { diagnostics, text } = await applyCodeAction(
                client,
                uri,
                action,
            );
            expect(errorsIn(diagnostics)).toEqual(errorsIn(before));
            expectRenameAtDeclaration(uri, text, kind, action);
            found[kind] = text;
        }
        client.close(uri);
    }
    return found;
}

function expectRenameAtDeclaration(
    uri: string,
    text: string,
    kind: Extraction,
    { command }: CodeAction,
): void {
    expect(command!.command).toBe('shoreline.renameAtPosition');
    const [target, line, character] = command!.arguments!;
    expect(target).toBe(uri);
    const at = new LineIndex(text).offsetAt(line, character);
    const keywords = kind === 'constant' ? ['const '] : ['const ', 'function '];
    expect(keywords.some((kw) => text.slice(at - kw.length, at) === kw)).toBe(
        true,
    );
    expect(/^\w+/.exec(text.slice(at))![0]).toMatch(
        new RegExp(`^${NEW_NAME[kind]}\\d*$`),
    );
}

/** Tests the exact patch that each extraction leaves. */
export function extracts(title: string, cases: readonly Case[]): void {
    describe(title, () => {
        test.each(cases)('%s', async (_name, marked, { constant, ...rest }) => {
            const expected: Extracted = {};
            if (constant !== undefined) {
                expected.constant = textOf(constant);
            }
            if (rest.function !== undefined) {
                expected.function = textOf(rest.function);
            }
            expect(await extractions(marked)).toEqual(expected);
        });
    });
}

/** Tests that nothing can be extracted. */
export function offersNoExtract(
    title: string,
    cases: readonly (readonly [name: string, marked: PatchText])[],
): void {
    extracts(
        title,
        cases.map(([name, marked]) => [name, marked, {}]),
    );
}

/** What the name `result` holds after a patch that uses no module has run. */
function resultOf(source: string): unknown {
    const code = transpile(source).outputText;
    return vm.runInNewContext(`${code}\n;JSON.stringify(result)`);
}

/**
 * Tests that a constant, which would be worked out too early, is not offered,
 * and that a function leaves `result` as it was.
 */
export function offersNoConstant(
    title: string,
    cases: readonly (readonly [name: string, marked: PatchText])[],
): void {
    describe(title, () => {
        test.each(cases)('%s', async (_name, marked) => {
            const result = resultOf(selectionIn(marked).source);
            const found = await extractions(marked);
            expect(Object.keys(found)).toEqual(['function']);
            expect(resultOf(textOf(found.function!))).toEqual(result);
        });
    });
}
