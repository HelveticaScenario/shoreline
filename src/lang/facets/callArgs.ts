import { outerRange, type Property, type ShorelineNode } from '../ast';
import { unwrapAssertions } from '../nodeQueries';
import type { CallStep } from './chain';
import { jointOf, reportFacet, type DiffContext } from './context';
import { nameWithin } from './ids';
import {
    canonicalEqual,
    hasSpreadArg,
    isSimpleObject,
    labelForArgNode,
    propertyKeyName,
} from './syntax';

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

/**
 * Diffs the arguments of two calls of the same function, keyed
 * `<stepKey>.<param>`. A call with a spread argument changes as one facet.
 */
export function diffCallArgs(
    cStep: CallStep,
    lStep: CallStep,
    stepKey: string,
    ctx: DiffContext,
): void {
    const cArgs = cStep.node.arguments;
    const lArgs = lStep.node.arguments;
    if (hasSpreadArg(cArgs) || hasSpreadArg(lArgs)) {
        if (!canonicalEqual(cStep.node, lStep.node)) {
            reportFacet(
                ctx,
                stepKey,
                'modified',
                cStep.name,
                lStep.node,
                cStep.node,
            );
        }
        return;
    }

    // A positional parameter name never collides with an option key.
    const optionKeys = singleObjectKeys(cArgs, lArgs);
    const argKey = ({ params }: CallStep, index: number): string => {
        const param = params.at(index);
        return `${stepKey}.${
            param && !optionKeys?.has(param) ? param : String(index)
        }`;
    };
    const nameOf = ({ name, params }: CallStep, index: number): string =>
        params.at(index)
            ? nameWithin(name, params[index])
            : `${name.split('.').at(-1)} argument`;
    const labelOf = (index: number) =>
        labelForArgNode(lStep.name, lArgs, index, nameOf(lStep, index));

    const shared = Math.min(cArgs.length, lArgs.length);
    for (let i = 0; i < shared; i++) {
        const key = argKey(lStep, i);
        const cUn = unwrapAssertions(cArgs[i]);
        const isOptions =
            optionKeys !== null &&
            isSimpleObject(cUn) &&
            isSimpleObject(unwrapAssertions(lArgs[i]));
        const isChain =
            cUn.type === 'CallExpression' || cUn.type === 'MemberExpression';
        ctx.diffExpr(
            cArgs[i],
            lArgs[i],
            isOptions ? stepKey : isChain ? `${key}/` : key,
            isOptions ? lStep.name : labelOf(i),
        );
    }
    for (let i = shared; i < lArgs.length; i++) {
        const added = outerRange(lArgs[i]);
        reportFacet(ctx, argKey(lStep, i), 'added', labelOf(i), added, null);
    }
    const at =
        shared > 0 ? outerRange(lArgs[shared - 1]).end : lStep.node.end - 1;
    for (let i = shared; i < cArgs.length; i++) {
        reportFacet(
            ctx,
            argKey(cStep, i),
            'removed',
            nameOf(cStep, i),
            { end: at, start: at },
            outerRange(cArgs[i]),
            jointOf(ctx, at, lArgs.length, shared > 0, i === 0),
        );
    }
}
