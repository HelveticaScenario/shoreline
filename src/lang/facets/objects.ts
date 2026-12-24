import type { ObjectExpression, Property } from '../ast';
import {
    committedText,
    committedWith,
    jointOf,
    listEdits,
    takeFacet,
    type DiffContext,
    type TextReplace,
} from './context';
import { canonicalEqual, propertyKeyName } from './syntax';

type SimpleObject = ObjectExpression & { properties: Property[] };

function byKey(obj: SimpleObject): Map<string, Property> {
    const out = new Map<string, Property>();
    for (const prop of obj.properties) {
        const key = propertyKeyName(prop);
        if (key) {
            out.set(key, prop);
        }
    }
    return out;
}

/**
 * Diffs two object literals property by property, keyed `<prefix>.<key>`, and
 * returns the committed object with the selected properties spliced in.
 */
export function diffAndSpliceObject(
    cObj: SimpleObject,
    lObj: SimpleObject,
    prefix: string,
    ctx: DiffContext,
): string {
    const cByKey = byKey(cObj);
    const lByKey = byKey(lObj);
    const keyOf = (key: string) => (prefix ? `${prefix}.${key}` : key);

    const added: string[] = [];
    const removed = new Set<number>();
    const replaced: TextReplace[] = [];

    for (const lProp of lObj.properties) {
        const key = propertyKeyName(lProp);
        if (!key) {
            continue;
        }
        const cProp = cByKey.get(key);
        if (!cProp) {
            if (takeFacet(ctx, keyOf(key), 'added', key, lProp, null)) {
                added.push(ctx.liveSource.slice(lProp.start, lProp.end));
            }
            continue;
        }
        if (canonicalEqual(cProp.value, lProp.value)) {
            continue;
        }
        const nextText = ctx.diffExpr(
            cProp.value,
            lProp.value,
            keyOf(key),
            key,
        );
        if (!ctx.selected || nextText === committedText(ctx, cProp.value)) {
            continue;
        }
        replaced.push(
            cProp.shorthand
                ? {
                      end: cProp.end,
                      start: cProp.start,
                      text: `${committedText(ctx, cProp.key)}: ${nextText}`,
                  }
                : {
                      end: cProp.value.end,
                      start: cProp.value.start,
                      text: nextText,
                  },
        );
    }

    (cObj.properties as Property[]).forEach((cProp, ci) => {
        const key = propertyKeyName(cProp);
        if (!key || lByKey.has(key)) {
            return;
        }
        let anchor = Math.min(lObj.start + 1, lObj.end);
        let hasBefore = false;
        for (let prev = ci - 1; prev >= 0; prev--) {
            const prevKey = propertyKeyName(cObj.properties[prev]);
            const prevLive = prevKey ? lByKey.get(prevKey) : undefined;
            if (prevLive) {
                anchor = prevLive.end;
                hasBefore = true;
                break;
            }
        }
        if (
            takeFacet(
                ctx,
                keyOf(key),
                'removed',
                key,
                {
                    end: anchor,
                    start: anchor,
                },
                cProp,
                jointOf(
                    ctx,
                    anchor,
                    lObj.properties.length,
                    hasBefore,
                    ci === 0,
                ),
            )
        ) {
            removed.add(ci);
        }
    });

    if (!ctx.selected) {
        return '';
    }
    return committedWith(
        ctx,
        cObj,
        listEdits({
            added,
            inside: { end: cObj.end - 1, start: cObj.start + 1 },
            items: cObj.properties,
            pad: ' ',
            removed,
            replaced,
        }),
    );
}
