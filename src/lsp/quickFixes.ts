import { fileURLToPath } from 'node:url';
import type { ModuleSchema } from '@modular/core';
import type {
    CodeAction,
    CodeActionContext,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import { SymbolFlags } from 'typescript-7/async';
import {
    DIAGNOSTIC_CODES,
    LineIndex,
    backtickedPattern,
    booleanLiteral,
    dottedName,
    findInnermostNodeAt,
    isIdentifier,
    isNode,
    projectOriginalPosition,
    propertyName,
    signedNumericLiteral,
    type ShorelineNode,
} from '@shoreline/lang';
import {
    PLACE_CURSOR_COMMAND,
    formatShorelineText,
    isValidShoreline,
    minimalTextEdits,
    offsetRangeFromLspRange,
    versionedWorkspaceEdit,
    withTimeout,
    type OpenDocumentState,
} from './lspHelpers';
import type { ShorelineLspSettings } from './protocol';
import type { TscBridge } from './tscBridge';

function levenshtein(a: string, b: string): number {
    if (Math.abs(a.length - b.length) > 2) {
        return 3;
    }
    const m = a.length;
    const n = b.length;
    const dp: number[] = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
        let prev = dp[0];
        dp[0] = i;
        for (let j = 1; j <= n; j++) {
            const temp = dp[j];
            dp[j] =
                a[i - 1] === b[j - 1]
                    ? prev
                    : 1 + Math.min(prev, dp[j], dp[j - 1]);
            prev = temp;
        }
    }
    return dp[n];
}

async function findClosestSymbolInScope(
    doc: OpenDocumentState,
    origOffset: number,
    badName: string,
    bridge: TscBridge,
): Promise<string | null> {
    if (!badName || badName.length < 2) {
        return null;
    }
    const api = await bridge.getApi();
    if (!api) {
        return null;
    }
    const vPos = projectOriginalPosition(
        doc.lowered.spanMap,
        origOffset,
        SpanMapFeature.Completion,
    );
    if (vPos === null) {
        return null;
    }
    return withTimeout(
        (async () => {
            const file = fileURLToPath(doc.virtualUri);
            const snapshot = await api.getCurrentLanguageServerSnapshot();
            try {
                const project = await snapshot.getDefaultProjectForFile(file);
                if (!project) {
                    return null;
                }
                const syms = await project.checker.getSymbolsInScope(
                    { document: file, position: vPos },
                    SymbolFlags.Value,
                );
                let bestName: string | null = null;
                let bestDist = 3;
                for (const sym of syms) {
                    if (
                        sym.name.startsWith('__sl_') ||
                        sym.name.startsWith('__Sl')
                    ) {
                        continue;
                    }
                    const d = levenshtein(badName, sym.name);
                    if (d > 0 && d < bestDist) {
                        bestDist = d;
                        bestName = sym.name;
                    }
                }
                return bestName;
            } finally {
                await snapshot.dispose();
            }
        })(),
        1000,
        null,
    );
}

async function computeControlQuickFixes(
    doc: OpenDocumentState,
    offset: number,
    schemas: readonly ModuleSchema[],
    settings: ShorelineLspSettings,
): Promise<CodeAction[]> {
    const actions: CodeAction[] = [];
    const hit = findInnermostNodeAt(doc.parsed.program, offset);
    if (!hit) {
        return actions;
    }

    const { node, ancestors } = hit;
    const schemaByName = new Map(schemas.map((s) => [s.name, s]));

    // Inside `$slider`/`$btn`/`$toggleBtn` -> swap or unwrap
    for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i];
        if (anc.type !== 'CallExpression' || !isNode(anc.callee)) {
            continue;
        }
        const callee = dottedName(anc.callee);
        if (
            callee !== '$slider' &&
            callee !== '$btn' &&
            callee !== '$toggleBtn'
        ) {
            continue;
        }
        const args = Array.isArray(anc.arguments) ? anc.arguments : [];
        if (callee === '$btn' || callee === '$toggleBtn') {
            const swapTo = callee === '$btn' ? '$toggleBtn' : '$btn';
            const candidate =
                doc.text.slice(0, anc.callee.start) +
                swapTo +
                doc.text.slice(anc.callee.end);
            if (isValidShoreline(candidate)) {
                const formatted = await formatShorelineText(
                    candidate,
                    settings,
                ).catch(() => candidate);
                actions.push({
                    edit: versionedWorkspaceEdit(
                        doc,
                        minimalTextEdits(doc.lines, doc.text, formatted),
                    ),
                    kind: 'quickfix',
                    title: `Convert to ${swapTo}`,
                });
            }
        }
        if (callee === '$slider' && isNode(args[0])) {
            const valText = doc.text.slice(args[0].start, args[0].end);
            const candidate =
                doc.text.slice(0, anc.start) +
                valText +
                doc.text.slice(anc.end);
            if (isValidShoreline(candidate)) {
                const formatted = await formatShorelineText(
                    candidate,
                    settings,
                ).catch(() => candidate);
                actions.push({
                    edit: versionedWorkspaceEdit(
                        doc,
                        minimalTextEdits(doc.lines, doc.text, formatted),
                    ),
                    kind: 'quickfix',
                    title: 'Unwrap $slider to literal',
                });
            }
        }
        return actions;
    }

    // Literal inside a module call -> wrap in `$slider`/`$btn`/`$toggleBtn`
    const literalNode =
        node.type === 'Literal' &&
        ancestors.at(-1)?.type === 'UnaryExpression' &&
        (ancestors.at(-1)!.operator === '-' ||
            ancestors.at(-1)!.operator === '+')
            ? ancestors.at(-1)!
            : node;
    const numVal = signedNumericLiteral(literalNode);
    const boolVal = booleanLiteral(literalNode);
    if (numVal === null && boolVal === null) {
        return actions;
    }

    let enclosingCall: ShorelineNode | null = null;
    let paramName: string | undefined;
    let argIndex = -1;

    for (let i = ancestors.length - 1; i >= 0; i--) {
        const anc = ancestors[i];
        if (anc.type === 'Property' && !paramName) {
            paramName = propertyName(anc) ?? undefined;
        }
        if (anc.type === 'CallExpression' && isNode(anc.callee)) {
            enclosingCall = anc;
            const args = Array.isArray(anc.arguments) ? anc.arguments : [];
            argIndex = args.findIndex(
                (a) =>
                    isNode(a) &&
                    a.start <= literalNode.start &&
                    literalNode.end <= a.end,
            );
            break;
        }
    }

    if (!enclosingCall || !isNode(enclosingCall.callee)) {
        return actions;
    }
    const callee = dottedName(enclosingCall.callee);
    const method =
        enclosingCall.callee.type === 'MemberExpression' &&
        !enclosingCall.callee.computed &&
        isIdentifier(enclosingCall.callee.property)
            ? enclosingCall.callee.property.name
            : null;
    if (callee === '$slider' || callee === '$btn' || callee === '$toggleBtn') {
        return actions;
    }

    const schema =
        (callee ? schemaByName.get(callee) : undefined) ??
        (method ? schemaByName.get(`$${method}`) : undefined);
    const positional = schema?.positionalArgs ?? [];
    const resolvedParamName =
        paramName ?? (argIndex >= 0 ? positional[argIndex]?.name : undefined);
    const pSchema = resolvedParamName
        ? schema?.signalParams?.find((p) => p.name === resolvedParamName)
        : undefined;

    const makeWrapAction = async (
        title: string,
        replacement: string,
    ): Promise<CodeAction | null> => {
        const candidate =
            doc.text.slice(0, literalNode.start) +
            replacement +
            doc.text.slice(literalNode.end);
        if (!isValidShoreline(candidate)) {
            return null;
        }
        const formatted = await formatShorelineText(candidate, settings).catch(
            () => candidate,
        );
        const formattedLines = new LineIndex(formatted);
        const insertedIdx = formatted.indexOf(
            replacement.slice(0, Math.min(12, replacement.length)),
            Math.max(0, literalNode.start - 20),
        );
        const cursorOffset =
            insertedIdx >= 0
                ? insertedIdx + replacement.length
                : literalNode.start + replacement.length;
        const cursorPos = formattedLines.positionAt(
            Math.min(cursorOffset, formatted.length),
        );
        return {
            command: {
                arguments: [doc.uri, cursorPos.line, cursorPos.character],
                command: PLACE_CURSOR_COMMAND,
                title: 'Place cursor after control',
            },
            edit: versionedWorkspaceEdit(
                doc,
                minimalTextEdits(doc.lines, doc.text, formatted),
            ),
            kind: 'quickfix',
            title,
        };
    };

    const label = pSchema?.name ?? paramName ?? 'value';
    const quote = settings.shorelineQuoteStyle === 'double' ? '"' : "'";

    if (numVal !== null) {
        const rangeMin =
            pSchema?.controlMin ?? pSchema?.minValue ?? Math.min(0, numVal);
        const rangeMax =
            pSchema?.controlMax ?? pSchema?.maxValue ?? Math.max(5, numVal);
        const sliderCode = `$slider(${numVal}, ${rangeMin}, ${rangeMax}, { label: ${quote}${label}${quote} })`;
        const sliderAction = await makeWrapAction(
            `Wrap in $slider (${rangeMin}..${rangeMax})`,
            sliderCode,
        );
        if (sliderAction) {
            actions.push(sliderAction);
        }
        if (pSchema?.paramType === 'trig' || pSchema?.paramType === 'gate') {
            const btnCode =
                pSchema.paramType === 'trig'
                    ? `$btn({ label: ${quote}${label}${quote} })`
                    : `$toggleBtn({ label: ${quote}${label}${quote} })`;
            const btnAction = await makeWrapAction(
                `Replace with ${pSchema.paramType === 'trig' ? '$btn' : '$toggleBtn'}`,
                btnCode,
            );
            if (btnAction) {
                actions.push(btnAction);
            }
        }
    } else if (boolVal !== null) {
        const toggleCode = `$toggleBtn({ label: ${quote}${label}${quote} })`;
        const toggleAction = await makeWrapAction(
            'Replace with $toggleBtn',
            toggleCode,
        );
        if (toggleAction) {
            actions.push(toggleAction);
        }
    }

    return actions;
}

/** Computes Quick Fixes (SL1001 pattern quotes, TS2551/2552 spelling, literal <-> controls). */
export async function computeQuickFixes(
    doc: OpenDocumentState,
    offset: number,
    context: CodeActionContext,
    bridge: TscBridge,
    schemas: readonly ModuleSchema[],
    settings: ShorelineLspSettings,
): Promise<CodeAction[]> {
    const actions: CodeAction[] = [];
    for (const diag of context.diagnostics) {
        if (diag.code === DIAGNOSTIC_CODES.PATTERN_QUOTE) {
            const dSpan = offsetRangeFromLspRange(doc.lines, diag.range);
            const fixed = backtickedPattern(
                doc.text.slice(dSpan.start, dSpan.end),
            );
            if (fixed) {
                actions.push({
                    diagnostics: [diag],
                    edit: versionedWorkspaceEdit(doc, [
                        { newText: fixed, range: diag.range },
                    ]),
                    isPreferred: true,
                    kind: 'quickfix',
                    title: `Use backticks: ${fixed}`,
                });
            }
        }
        if (diag.code === 2551 || diag.code === 2552) {
            const diagText =
                typeof diag.message === 'string'
                    ? diag.message
                    : diag.message.value;
            const m = /Did you mean '([^']+)'\?/.exec(diagText);
            if (m) {
                actions.push({
                    diagnostics: [diag],
                    edit: versionedWorkspaceEdit(doc, [
                        { newText: m[1], range: diag.range },
                    ]),
                    isPreferred: true,
                    kind: 'quickfix',
                    title: `Change spelling to '${m[1]}'`,
                });
            } else {
                const dSpan = offsetRangeFromLspRange(doc.lines, diag.range);
                const badName = doc.text.slice(dSpan.start, dSpan.end);
                const suggestion = await findClosestSymbolInScope(
                    doc,
                    dSpan.start,
                    badName,
                    bridge,
                );
                if (suggestion) {
                    actions.push({
                        diagnostics: [diag],
                        edit: versionedWorkspaceEdit(doc, [
                            { newText: suggestion, range: diag.range },
                        ]),
                        kind: 'quickfix',
                        title: `Change spelling to '${suggestion}'`,
                    });
                }
            }
        }
    }

    const controlActions = await computeControlQuickFixes(
        doc,
        offset,
        schemas,
        settings,
    );
    actions.push(...controlActions);
    return actions;
}
