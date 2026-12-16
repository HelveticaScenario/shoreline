import type { CodeAction } from 'vscode-languageserver-protocol';
import {
    allControlCalls,
    codeStyleFromPrettier,
    nodesTouching,
    ungroupedLabels,
    unusedName,
    type ScopeIndex,
    type ShorelineNode,
} from '@shoreline/lang';
import { REFACTOR_TIMEOUT_MS } from '../checker';
import type { OpenDocumentState } from '../documentStore';
import { isNotReady } from '../responseError';
import type { RequestContext } from '../serverServices';
import { libPathFor } from '../sessionDir';
import { addFixes } from './addFixes';
import { controlFixAction } from './applyFix';
import type { ControlFix } from './controlFix';
import { FormatPicker } from './formatFix';
import { LiteralFixes } from './literalFixes';
import { resolveCalls } from './resolveCalls';
import { singleLiteralSignal, swapFixes } from './swapFixes';

const CONTROL_NAME = /\$(?:slider|btn|toggleBtn|c)\b/g;

/** How many characters one answer formats, shared by its fixes. */
const MAX_FORMATTED = 2000;

/** Whether the patch has its own value for a name `fix` writes at `node`. */
function usesPatchNames(
    { text }: ControlFix,
    node: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return (text.match(CONTROL_NAME) ?? []).some(
        (name) => scopes.lookUp(name, node) !== null,
    );
}

async function controlFixesAt(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    cursor: number,
): Promise<ControlFix[]> {
    const { parsed, scopes, text } = doc;
    const atCursor = nodesTouching(parsed.program, cursor);
    const controls = allControlCalls(parsed.program).filter(
        ({ call, kind }) => kind !== '$cGroup' && atCursor.includes(call),
    );
    const isBuiltIn = (fix: ControlFix) =>
        !usesPatchNames(fix, atCursor[0], scopes);
    const swapped = controls.at(-1);
    const swaps = swapped ? swapFixes(swapped, text).filter(isBuiltIn) : [];

    const calls = atCursor.filter(({ type }) => type === 'CallExpression');
    const member = atCursor.find((node) => node.type === 'Property');
    const lifted = member
        ? singleLiteralSignal(member.value, text, scopes)
        : null;
    if (lifted && !calls.includes(lifted.call)) {
        calls.push(lifted.call);
    }
    if (calls.length === 0) {
        return swaps;
    }
    let resolved;
    try {
        resolved = await services.checker.withChecker(
            doc,
            { signal, timeoutMs: REFACTOR_TIMEOUT_MS },
            (context) =>
                resolveCalls(context, doc, calls, {
                    libPath: libPathFor(services.paths, doc.parsed.dialect),
                    schemas: services.getSchemas(),
                }),
        );
    } catch (error) {
        if (swaps.length > 0 && isNotReady(error)) {
            return swaps;
        }
        throw error;
    }

    const layout = codeStyleFromPrettier(services.getSettings());
    const taken = ungroupedLabels(doc.parsed.program, cursor);
    const fixes = new LiteralFixes({
        atCursor,
        cursor,
        label: (base) => unusedName(base, taken, ' ', 2),
        quote: layout.quote,
        resolved,
        scopes,
        source: text,
    }).all();
    fixes.push(...swaps);
    const call = calls.find(
        (one) => one.start <= cursor && cursor < one.end && resolved.has(one),
    );
    if (call) {
        fixes.push(
            ...addFixes({
                call,
                layout,
                parsed,
                resolved: resolved.get(call)!,
                taken,
            }),
        );
    }
    return fixes.filter(isBuiltIn);
}

/**
 * Actions that put a control in place of the value at `cursor`, add one for a
 * param the call there leaves unset, or turn one into something else. While
 * the type checker is not ready, only the last of these, or it fails.
 */
export async function controlQuickFixes(
    ctx: RequestContext,
    doc: OpenDocumentState,
    cursor: number,
): Promise<CodeAction[]> {
    const fixes = await controlFixesAt(ctx, doc, cursor);
    const settings = ctx.services.getSettings();
    const picker = new FormatPicker(doc, settings);
    const actions: CodeAction[] = [];
    for (const fix of fixes) {
        ctx.signal.throwIfAborted();
        const action = await controlFixAction(
            doc,
            fix,
            settings,
            picker,
            fix.unlaid ? MAX_FORMATTED / 2 : MAX_FORMATTED / fixes.length,
        );
        if (action) {
            actions.push(action);
        }
        await new Promise((resolve) => setImmediate(resolve));
    }
    return actions;
}
