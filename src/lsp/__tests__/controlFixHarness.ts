import type { CodeAction, Diagnostic } from 'vscode-languageserver-protocol';
import { expect } from 'vitest';
import { LineIndex } from '@shoreline/lang';
import { runPatch } from '../../main/dsl/__tests__/runPatch';
import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { PrettierConfig } from '../../shared/ipcTypes';
import { atCursor } from './cursorText';
import { applyCodeAction } from './lspTestHarness';
import { client } from './sharedClient';

export type FixKind = 'wrap' | 'add' | 'addAll' | 'unwrap' | 'swap';

/** A quick fix offered at the cursor. */
export interface OfferedFix {
    title: string;
    kind: FixKind;
    preferred: boolean;
    action: CodeAction;
    source: string;
    uri: string;
}

/** Prints each changed statement on as few lines as its text allows. */
export const ON_ONE_LINE: PrettierConfig = {
    printWidth: 1000,
    wetOnSameLine: false,
};

let opened = 0;

function kindOf(title: string): FixKind {
    if (title === 'Add controls for all unset params') {
        return 'addAll';
    }
    if (title.startsWith('Add ')) {
        return 'add';
    }
    if (title.startsWith('Replace $slider with')) {
        return 'unwrap';
    }
    return /^Replace \$(?:btn|toggleBtn) with/.test(title) ? 'swap' : 'wrap';
}

/** The fixes at `|`, which each print a patch that has semicolons with them. */
export async function fixesAt(
    marked: string,
    settings: PrettierConfig = ON_ONE_LINE,
): Promise<{ source: string; fixes: OfferedFix[] }> {
    const { position, text: source } = atCursor(marked);
    client.server.updateSettings(
        resolvePrettierOptions({ semi: source.includes(';'), ...settings }),
    );
    const uri = `file:///control-fix-${opened++}.sl`;
    client.open(uri, source);
    const actions = await client.request<CodeAction[]>(
        'textDocument/codeAction',
        {
            context: { diagnostics: [], only: ['quickfix'] },
            range: { end: position, start: position },
            textDocument: { uri },
        },
    );
    return {
        fixes: actions.map((action) => ({
            action,
            kind: kindOf(action.title),
            preferred: action.isPreferred === true,
            source,
            title: action.title,
            uri,
        })),
        source,
    };
}

function errorsOf(diagnostics: readonly Diagnostic[]): string[] {
    return diagnostics
        .filter(({ severity }) => severity === 1 || severity === 2)
        .map(({ code, message }) => JSON.stringify([code, message]))
        .sort();
}

function runs(source: string): unknown {
    try {
        runPatch(source);
        return 'runs';
    } catch (error) {
        return error;
    }
}

/** The patch after `fix`, and the errors it did not have before. */
export async function applyUnchecked(
    fix: OfferedFix,
): Promise<{ text: string; added: string[] }> {
    const { action, source, uri } = fix;
    if (client.document(uri).text !== source) {
        client.change(uri, source, client.document(uri).version + 1);
    }
    const before = errorsOf(await client.diagnostics(uri));
    const current = { ...action, edit: structuredClone(action.edit) };
    for (const change of current.edit?.documentChanges ?? []) {
        if ('textDocument' in change) {
            change.textDocument.version = client.document(uri).version;
        }
    }
    const { diagnostics, text } = await applyCodeAction(client, uri, current);
    return {
        added: errorsOf(diagnostics).filter((error) => !before.includes(error)),
        text,
    };
}

/**
 * The patch after `fix`, which has no error the patch did not have, and runs
 * if the patch did.
 */
export async function apply(fix: OfferedFix): Promise<string> {
    const { added, text } = await applyUnchecked(fix);
    expect(added, `${fix.title}:\n${text}`).toEqual([]);
    if (runs(fix.source) === 'runs') {
        expect(runs(text), `${fix.title}:\n${text}`).toBe('runs');
    }
    return text;
}

/** The patch after `fix`, up to where it puts the cursor. */
export async function textToCursor(fix: OfferedFix): Promise<string> {
    const { command } = fix.action;
    expect(command?.command).toBe('shoreline.placeCursor');
    const [uri, line, character] = command!.arguments as [
        string,
        number,
        number,
    ];
    expect(uri).toBe(fix.uri);
    const text = await apply(fix);
    return text.slice(0, new LineIndex(text).offsetAt(line, character));
}

/** The `$slider(...)` call that `fix` puts the cursor after. */
export async function sliderBeforeCursor(fix: OfferedFix): Promise<string> {
    const text = await textToCursor(fix);
    return text.slice(text.lastIndexOf('$slider('));
}

export function titled(
    fixes: readonly OfferedFix[],
    title: string,
): OfferedFix {
    const fix = fixes.find((one) => one.title === title);
    expect(
        fix,
        `${title} among ${fixes.map((one) => one.title).join(', ')}`,
    ).toBeDefined();
    return fix!;
}

export function addFix(
    fixes: readonly OfferedFix[],
    param: string,
): OfferedFix {
    return titled(fixes, `Add slider for '${param}'`);
}

/** The only fix that puts a control in place of something. */
export function wrapFix(fixes: readonly OfferedFix[]): OfferedFix {
    const wraps = fixes.filter(({ kind }) => kind === 'wrap');
    expect(wraps.map(({ title }) => title)).toHaveLength(1);
    return wraps[0];
}

/** The patch after the only such fix at `|`. */
export async function wrapped(marked: string): Promise<string> {
    const { fixes } = await fixesAt(marked);
    return apply(wrapFix(fixes));
}

export function addTitles(fixes: readonly OfferedFix[]): string[] {
    return fixes.filter(({ kind }) => kind === 'add').map(({ title }) => title);
}
