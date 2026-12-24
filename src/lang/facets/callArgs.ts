import { outerRange, type Property, type ShorelineNode } from '../ast';
import { unwrapAssertions } from '../nodeQueries';
import type { ChainStep } from './chain';
import {
    committedText,
    committedWith,
    isSelected,
    jointOf,
    listEdits,
    liveText,
    reportFacet,
    takeFacet,
    type DiffContext,
    type TextReplace,
} from './context';
import { formatFacetLabel } from './ids';
import { diffAndSpliceObject } from './objects';
import {
    callArgsOpenParen,
    canonicalEqual,
    hasSpreadArg,
    isSimpleObject,
    labelForArgNode,
    propertyKeyName,
} from './syntax';

type CallStep = Extract<ChainStep, { kind: 'call' | 'method' }>;

const PLAIN_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** The option keys of a call whose only object argument is its options. */
function singleObjectKeys(
    cArgs: readonly ShorelineNode[],
    lArgs: readonly ShorelineNode[],
): Set<string> | null {
    const isObject = (a: ShorelineNode) => isSimpleObject(unwrapAssertions(a));
    if (
        cArgs.filter(isObject).length !== 1 ||
        lArgs.filter(isObject).length !== 1
    ) {
        return null;
    }
    const keys = new Set<string>();
    for (const arg of [...cArgs, ...lArgs]) {
        const un = unwrapAssertions(arg);
        if (isSimpleObject(un)) {
            for (const prop of un.properties as Property[]) {
                const key = propertyKeyName(prop);
                if (key) {
                    keys.add(key);
                }
            }
        }
    }
    return keys;
}

/** A call with a spread argument changes as one facet. */
function spliceSpreadCall(
    cStep: CallStep,
    lStep: CallStep,
    stepKey: string,
    ctx: DiffContext,
    out: TextReplace[],
): void {
    if (canonicalEqual(cStep.node, lStep.node)) {
        return;
    }
    if (
        !takeFacet(ctx, stepKey, 'modified', cStep.name, lStep.node, cStep.node)
    ) {
        return;
    }
    const cOpen = callArgsOpenParen(ctx.committedSource, cStep.node);
    const lOpen = callArgsOpenParen(ctx.liveSource, lStep.node);
    if (cOpen !== -1 && lOpen !== -1) {
        out.push({
            end: cStep.node.end,
            start: cOpen,
            text: ctx.liveSource.slice(lOpen, lStep.node.end),
        });
    }
}

/**
 * Diffs the arguments of two calls of the same function, keyed
 * `<stepKey>.<param>`, and adds the replacements that splice the selected ones
 * into the committed call to `out`. Added arguments splice only as a run
 * straight after the kept ones, and removed ones only as a run at the end, so
 * no argument moves to another parameter.
 */
export function diffAndSpliceCallArgs(
    cStep: CallStep,
    lStep: CallStep,
    stepKey: string,
    ctx: DiffContext,
    out: TextReplace[],
): void {
    const cArgs = cStep.node.arguments;
    const lArgs = lStep.node.arguments;
    if (hasSpreadArg(cArgs) || hasSpreadArg(lArgs)) {
        spliceSpreadCall(cStep, lStep, stepKey, ctx, out);
        return;
    }

    // A positional parameter name never collides with an option key.
    const objectKeys = singleObjectKeys(cArgs, lArgs);
    const argKey = (step: CallStep, index: number): string => {
        const param = ctx.resolveParamName(
            step.name,
            step.kind === 'method',
            index,
        );
        return `${stepKey}.${
            param && !objectKeys?.has(param) && PLAIN_NAME.test(param)
                ? param
                : String(index)
        }`;
    };

    const shared = Math.min(cArgs.length, lArgs.length);
    const replaced: TextReplace[] = [];
    for (let i = 0; i < shared; i++) {
        const cArg = cArgs[i];
        const lArg = lArgs[i];
        if (canonicalEqual(cArg, lArg)) {
            continue;
        }
        const cUn = unwrapAssertions(cArg);
        const lUn = unwrapAssertions(lArg);
        const key = argKey(lStep, i);
        let target: ShorelineNode = cArg;
        let nextText: string;
        if (isSimpleObject(cUn) && isSimpleObject(lUn)) {
            target = cUn;
            nextText = diffAndSpliceObject(
                cUn,
                lUn,
                objectKeys ? stepKey : key,
                ctx,
            );
        } else {
            const isChain =
                cUn.type === 'CallExpression' ||
                cUn.type === 'MemberExpression';
            nextText = ctx.diffExpr(
                cArg,
                lArg,
                isChain ? `${key}/` : key,
                labelForArgNode(lStep.name, lArgs, i, lArg, key),
            );
        }
        if (ctx.selected && nextText !== committedText(ctx, target)) {
            replaced.push({
                end: target.end,
                start: target.start,
                text: nextText,
            });
        }
    }

    const added: string[] = [];
    let addable = true;
    for (let i = shared; i < lArgs.length; i++) {
        const key = argKey(lStep, i);
        const lArg = lArgs[i];
        const label = labelForArgNode(lStep.name, lArgs, i, lArg, key);
        const facetId = reportFacet(ctx, key, 'added', label, lArg, null);
        addable &&= isSelected(ctx, facetId);
        if (addable) {
            ctx.applied.add(facetId);
            added.push(liveText(ctx, outerRange(lArg)));
        }
    }

    const anchor = Math.max(lStep.node.start, lStep.node.end - 1);
    const removable = cArgs.map((cArg, i) => {
        if (i < shared) {
            return null;
        }
        const key = argKey(cStep, i);
        return reportFacet(
            ctx,
            key,
            'removed',
            formatFacetLabel(key),
            {
                end: anchor,
                start: anchor,
            },
            outerRange(cArg),
            jointOf(ctx, anchor, lArgs.length, shared > 0, i === 0),
        );
    });
    const removed = new Set<number>();
    for (let i = cArgs.length - 1; i >= shared; i--) {
        const facetId = removable[i]!;
        if (!isSelected(ctx, facetId)) {
            break;
        }
        ctx.applied.add(facetId);
        removed.add(i);
    }

    if (!ctx.selected) {
        return;
    }
    if (added.length === 0 && removed.size === 0) {
        out.push(...replaced);
        return;
    }
    const cOpen = callArgsOpenParen(ctx.committedSource, cStep.node);
    if (cOpen === -1) {
        return;
    }
    const call = { end: cStep.node.end, start: cOpen };
    out.push({
        ...call,
        text: committedWith(
            ctx,
            call,
            listEdits({
                added,
                inside: { end: call.end - 1, start: call.start + 1 },
                items: cArgs.map(outerRange),
                pad: '',
                removed,
                replaced,
            }),
        ),
    });
}
