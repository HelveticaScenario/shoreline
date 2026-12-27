import type { ObjectExpression, Property, ShorelineNode } from '../ast';
import { isPatternTag } from '../astLiterals';
import { unwrapAssertions } from '../nodeQueries';
import { diffArray } from './arrays';
import { diffChain } from './chainDiff';
import { unwindChain } from './chain';
import { jointOf, reportFacet, type DiffContext } from './context';
import { nameWithin } from './ids';
import {
    canonicalEqual,
    isBinaryExpression,
    isSimpleArray,
    isSimpleObject,
    propertyKeyName,
    sameMeaning,
} from './syntax';

type SimpleObject = ObjectExpression & { properties: Property[] };

/** The properties of `obj` by name, in the order they are written. */
function byName(obj: SimpleObject): Map<string, Property> {
    const props = obj.properties as Property[];
    return new Map(props.map((prop) => [propertyKeyName(prop)!, prop]));
}

/**
 * Diffs two object literals property by property, keyed `<prefix>.<key>`.
 * `owner` labels what holds the object, and is empty for a statement's own.
 */
function diffObject(
    cObj: SimpleObject,
    lObj: SimpleObject,
    prefix: string,
    owner: string,
    ctx: DiffContext,
): void {
    const cProps = byName(cObj);
    const lProps = byName(lObj);
    const keyOf = (name: string) => (prefix ? `${prefix}.${name}` : name);

    for (const [name, lProp] of lProps) {
        const cProp = cProps.get(name);
        const label = nameWithin(owner, name);
        if (cProp) {
            diffExpr(cProp.value, lProp.value, keyOf(name), label, ctx);
        } else {
            reportFacet(ctx, keyOf(name), 'added', label, lProp, null);
        }
    }

    // A removed property's place is after the nearest one before it that is
    // still in the live object.
    let before: Property | null = null;
    for (const [name, cProp] of cProps) {
        const lProp = lProps.get(name);
        if (lProp) {
            before = lProp;
            continue;
        }
        const at = before?.end ?? lObj.start + 1;
        reportFacet(
            ctx,
            keyOf(name),
            'removed',
            nameWithin(owner, name),
            { end: at, start: at },
            cProp,
            jointOf(
                ctx,
                at,
                lProps.size,
                before !== null,
                cProp === cObj.properties[0],
            ),
        );
    }
}

/**
 * Diffs two expressions at facet path `prefix`, where a trailing `/` marks a
 * chain position.
 */
export function diffExpr(
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    prefix: string,
    fallbackLabel: string,
    ctx: DiffContext,
): void {
    if (canonicalEqual(cNode, lNode)) {
        return;
    }

    const cUn = unwrapAssertions(cNode);
    const lUn = unwrapAssertions(lNode);
    const cleanPrefix = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;

    if (isSimpleObject(cUn) && isSimpleObject(lUn)) {
        diffObject(cUn, lUn, cleanPrefix, cleanPrefix && fallbackLabel, ctx);
        return;
    }

    if (isSimpleArray(cUn) && isSimpleArray(lUn)) {
        diffArray(cUn, lUn, cleanPrefix, cleanPrefix && fallbackLabel, ctx);
        return;
    }

    // Binary routing / arithmetic expressions (`$saw('c2') + $sine('g2')`, `sig * 0.5`).
    if (
        isBinaryExpression(cUn) &&
        isBinaryExpression(lUn) &&
        cUn.operator === lUn.operator
    ) {
        const keyOf = (side: string) =>
            cleanPrefix ? `${cleanPrefix}.${side}` : side;
        diffExpr(cUn.left, lUn.left, keyOf('lhs'), fallbackLabel, ctx);
        diffExpr(cUn.right, lUn.right, keyOf('rhs'), fallbackLabel, ctx);
        return;
    }

    if (diffChain(cUn, lUn, prefix, fallbackLabel, ctx)) {
        return;
    }

    const isPattern =
        lUn.type === 'TaggedTemplateExpression' && isPatternTag(lUn);
    const label = isPattern ? 'pattern' : fallbackLabel;
    if (cleanPrefix) {
        reportFacet(ctx, cleanPrefix, 'modified', label, lNode, cNode);
    } else {
        reportBody(ctx, cNode, lNode, label);
    }
}

function reportBody(
    ctx: DiffContext,
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    label: string,
): void {
    const { head } = unwindChain(lNode, ctx.paramsOf);
    const what = head.kind === 'call' ? head.name : label;
    reportFacet(ctx, 'body', 'structural', what, lNode, cNode);
}

/**
 * Diffs a statement's root expression as `diffExpr` does. A change no facet
 * stands for, such as `$delay` to `delay`, changes it whole.
 */
export function diffRoot(
    cNode: ShorelineNode,
    lNode: ShorelineNode,
    label: string,
    ctx: DiffContext,
): void {
    const reported = ctx.facets.length;
    diffExpr(cNode, lNode, '', label, ctx);
    if (ctx.facets.length === reported && !sameMeaning(cNode, lNode)) {
        reportBody(ctx, cNode, lNode, label);
    }
}
