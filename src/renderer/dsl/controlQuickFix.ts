/**
 * Quick-fix analysis for turning DSL params into Control panel controls.
 *
 * Given a patch source and a cursor offset, produces the actions the editor
 * can offer there: replacing a literal argument, or a literal element or
 * member inside one (or a `$c`/`$signal` holding just one), with a control,
 * adding a control for a signal param the call doesn't set yet, or turning
 * a `$slider` back into a `$c`. Every API
 * call resolves — module factories and chains, functions, and signal methods
 * (paramCallResolver.ts) — and which control, and its label, range, and
 * initial value, come from the param's metadata (paramControls.ts).
 *
 * Every fix is checked to add no parse error to the source; formatting the
 * edited statement happens separately (controlFixFormat.ts), only for the
 * fix the user picks.
 *
 * Pure and renderer-safe: no Monaco or Electron imports, so the analysis is
 * unit-testable against plain source strings.
 */
import ts from 'typescript';

import { propertyName } from '../../shared/dsl/ast/names';
import { parseDsl } from '../../shared/dsl/ast/parse';
import { findControlCalls } from '../../shared/dsl/controlCalls';
import type { Schemas } from '../../shared/dsl/schemaTypeResolver';
import { hintedRef } from './apiParamControls';
import type { ParamRef } from './apiParamControls';
import type { ApiIndex } from './apiSignatures';
import type { SlotStep } from './apiTypeSlots';
import { addFixes, dedupeLabel } from './controlAddFixes';
import type { CodeStyle, TextEdit } from './listEdits';
import {
    declaresSwapNames,
    liftText,
    singleLiteralSignal,
    unwrapFixes,
} from './controlSwap';
import { parseErrors } from '../../shared/dsl/ast/parse';
import { introducesSyntaxErrors } from './syntaxCheck';
import { asLiteral, createCallResolver } from './paramCallResolver';
import { wrapChoices } from './paramControls';
import type { ParamLiteral } from './paramControls';

export interface ControlQuickFix extends TextEdit {
    title: string;
    kind: 'wrap' | 'add' | 'addAll' | 'unwrap';
    /** Offset within newText where the inserted control call begins. */
    controlOffset: number;
    /** Offset within newText just past the inserted control call. */
    caretOffset: number;
    /** The default choice with the cursor on the replaced literal — surfaces
     *  as isPreferred. */
    preferred?: boolean;
}

/** What resolves a call: the module schemas and the DSL lib's index. */
export interface ControlApi {
    schemas: Schemas;
    index: ApiIndex;
}

export function computeControlQuickFixes(
    source: string,
    cursorOffset: number,
    { schemas, index }: ControlApi,
    layout: CodeStyle,
): ControlQuickFix[] {
    const { quote } = layout;
    const file = parseDsl(source);
    const chainAt = (pos: number): ts.Node[] => {
        const chain: ts.Node[] = [];
        for (let n = tokenAt(file, pos); n; n = n.parent) {
            chain.push(n);
        }
        return chain;
    };
    // A caret sits between characters, and tokenAt returns the token
    // starting at an offset, so a caret just past a literal (`2.5|`)
    // resolves to the following token. Literals are searched from the
    // character left of the caret too, so a caret at either edge is on one.
    const atCursor = chainAt(cursorOffset);
    const literalsAtCursor = [
        ...new Set([...chainAt(cursorOffset - 1), ...atCursor]),
    ];
    if (literalsAtCursor.length === 0) {
        return [];
    }
    // tokenAt also resolves trivia positions to the following token.
    // Candidates must contain the cursor by their non-trivia range to count
    // as "at the cursor".
    const containsCursor = (n: ts.Node) =>
        cursorOffset >= n.getStart(file) && cursorOffset <= n.getEnd();

    const resolveCall = createCallResolver(file, schemas, index);
    const swappable = !declaresSwapNames(file);
    const existingLabels = collectRootLabels(file);
    const label = (base: string) => dedupeLabel(base, existingLabels);

    /** Fixes replacing `node` as the value of `param` with a control
     *  set to `literal`: the literal itself, or a `$c`/`$signal` holding
     *  just that literal, which the control stands in for. */
    const wrapFixes = (
        node: ts.Node,
        literal: ParamLiteral,
        param: ParamRef,
    ): ControlQuickFix[] => {
        const onLiteral = containsCursor(node);
        const consumed = ts.isCallExpression(node)
            ? `Replace ${liftText(node, file)} with `
            : null;
        return wrapChoices(param.label, literal, param.spec, label, quote).map(
            (choice) => ({
                caretOffset: choice.text.length,
                controlOffset: 0,
                kind: 'wrap',
                newText: choice.text,
                preferred: onLiteral && choice.preferred,
                span: { end: node.getEnd(), start: node.getStart(file) },
                title: consumed
                    ? choice.title.replace(WRAP_TITLE_HEAD, consumed)
                    : choice.title,
            }),
        );
    };

    /**
     * The slot `expr` fills in an argument of a call that resolves — the
     * argument itself, or an array element or object member inside it,
     * however deep — with the param a control can drive there (null when
     * none can); null when `expr` fills no such slot.
     */
    const slotOf = (expr: ts.Expression): { param: ParamRef | null } | null => {
        const path: SlotStep[] = [];
        let node: ts.Expression = expr;
        for (;;) {
            const parent: ts.Node | undefined = node.parent;
            if (!parent) {
                return null;
            }
            if (ts.isCallExpression(parent)) {
                const at = parent.arguments.indexOf(node);
                const resolved = at >= 0 ? resolveCall(parent) : null;
                return resolved ? { param: resolved.slot(at, path) } : null;
            }
            if (ts.isArrayLiteralExpression(parent)) {
                const at = parent.elements.indexOf(node);
                // A spread before the element leaves its position unknown.
                if (parent.elements.slice(0, at).some(ts.isSpreadElement)) {
                    return null;
                }
                path.unshift({ element: at });
                node = parent;
            } else if (
                ts.isPropertyAssignment(parent) &&
                parent.initializer === node &&
                ts.isObjectLiteralExpression(parent.parent)
            ) {
                const key = propertyName(parent);
                if (!key) {
                    return null;
                }
                path.unshift({ member: key });
                node = parent.parent;
            } else {
                return null;
            }
        }
    };

    /**
     * Fixes replacing the `$c`/`$signal` call `call`, holding just
     * `literal`, with a control, or null when the control cannot stand in
     * for it. In a call's slot the control takes that slot's param, and
     * replaces the call only where a literal there would get a control.
     * Elsewhere it takes the call's own value param, or a generic 0–5
     * control where that offers none (`$signal` takes audio), named after
     * the variable or object key the call initializes.
     */
    const consumeFixes = (
        call: ts.CallExpression,
        literal: ParamLiteral,
    ): ControlQuickFix[] | null => {
        if (!swappable) {
            return null;
        }
        const slot = slotOf(call);
        if (slot) {
            const fixes = slot.param
                ? wrapFixes(call, literal, slot.param)
                : [];
            return fixes.length > 0 ? fixes : null;
        }
        const parent = call.parent;
        const name =
            (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)
                ? parent.name.text
                : ts.isPropertyAssignment(parent)
                  ? propertyName(parent)
                  : null) ?? 'value';
        const own = resolveCall(call)?.argParam(0);
        const fromOwn = own
            ? wrapFixes(call, literal, { ...own, label: name })
            : [];
        return fromOwn.length > 0
            ? fromOwn
            : wrapFixes(call, literal, hintedRef(name, {}));
    };

    /** Fixes replacing the literal at the cursor, or the `$c`/`$signal`
     *  holding one: a literal in any slot, or the value of an option member
     *  whose key the cursor is on. */
    const literalWraps = ((): ControlQuickFix[] => {
        for (const node of literalsAtCursor) {
            const consumable =
                singleLiteralSignal(node, file) ??
                (node.parent && singleLiteralSignal(node.parent, file));
            const consumed =
                consumable && containsCursor(consumable.call)
                    ? consumeFixes(consumable.call, consumable.literal)
                    : null;
            if (consumed) {
                return consumed;
            }
            const literal = asLiteral(node, file);
            if (!literal || !containsCursor(node)) {
                continue;
            }
            const param = slotOf(node as ts.Expression)?.param;
            if (param) {
                return wrapFixes(node, literal, param);
            }
        }
        for (const node of literalsAtCursor) {
            if (!ts.isPropertyAssignment(node) || !containsCursor(node)) {
                continue;
            }
            const init = node.initializer;
            const consumable = singleLiteralSignal(init, file);
            const consumed =
                consumable && consumeFixes(consumable.call, consumable.literal);
            if (consumed) {
                return consumed;
            }
            const param = slotOf(init)?.param;
            const literal = asLiteral(init, file);
            return param && literal ? wrapFixes(init, literal, param) : [];
        }
        return [];
    })();

    const fixes = [
        ...literalWraps,
        ...(swappable
            ? unwrapFixes(file, literalsAtCursor, containsCursor)
            : []),
    ];

    // "Add … for <param>" — signal params the innermost resolvable call
    // doesn't set yet.
    for (const node of atCursor) {
        if (!ts.isCallExpression(node) || !containsCursor(node)) {
            continue;
        }
        const resolved = resolveCall(node);
        if (resolved) {
            fixes.push(
                ...addFixes(file, node, resolved, existingLabels, layout),
            );
            break;
        }
    }

    const errors = parseErrors(file);
    return fixes.filter((fix) => !introducesSyntaxErrors(source, fix, errors));
}

/** The start of a wrap choice's title, before the control it names. */
const WRAP_TITLE_HEAD = /^(?:Wrap '[^']*' in|Replace '[^']*' with) /;

/**
 * The deepest node or token whose full range, leading trivia included,
 * holds `pos`: the token starting at `pos`, or the one following trivia
 * there.
 */
function tokenAt(file: ts.SourceFile, pos: number): ts.Node | undefined {
    if (pos < 0) {
        return undefined;
    }
    let node: ts.Node | undefined;
    for (;;) {
        const next: ts.Node | undefined = (node ?? file)
            .getChildren(file)
            .find((c) => c.pos <= pos && pos < c.end);
        if (!next) {
            return node;
        }
        node = next;
    }
}

/**
 * Labels of every ungrouped control in the source. Sliders and buttons share
 * one label namespace per group, and the generated controls are ungrouped.
 */
function collectRootLabels(file: ts.SourceFile): Set<string> {
    const labels = new Set<string>();
    for (const { kind, call, group } of findControlCalls(file)) {
        const first = call.arguments[0];
        if (
            kind !== '$cGroup' &&
            group.length === 0 &&
            first &&
            ts.isStringLiteralLike(first)
        ) {
            labels.add(first.text);
        }
    }
    return labels;
}
