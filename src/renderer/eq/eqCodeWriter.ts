/** How an EQ panel's changes reach the running module and the code. */
import {
    computeEqSourceEdit,
    type EqField,
    type EqListTarget,
    eqLiteralSpans,
} from '@shoreline/lang';
import type { SerializedFieldValue } from '../../shared/sessionTypes';
import { EQ_MODULE_TYPE } from '../../shared/dsl/eqPanelTypes';
import type { LiteralWrite } from '../app/editGesture';
import { PanelWriter } from '../inlinePanel/codeWriter';
import { isPerLane, sectionLists } from './eqPanelModel';
import {
    type PanelRuntime,
    paramsAreModulated,
    parseSectionKey,
} from './eqPanelRuntime';

interface EqFieldWrite extends LiteralWrite {
    target: EqListTarget;
    index: number;
    field: EqField;
}

/** The source shape of list `list`, `count` sections long. */
export function listTarget(
    { params }: PanelRuntime,
    list: number,
    count: number,
): EqListTarget {
    return {
        count,
        list: isPerLane(params) ? list : null,
        listCount: sectionLists(params).length,
    };
}

export function serializeEqField(
    literal: (quote: "'" | '"') => string,
): SerializedFieldValue {
    const raw = literal("'");
    if (
        raw.length >= 2 &&
        ((raw.startsWith("'") && raw.endsWith("'")) ||
            (raw.startsWith('"') && raw.endsWith('"')))
    ) {
        return { quoted: true, text: raw.slice(1, -1) };
    }
    return { text: raw };
}

export const eqWriter = new PanelWriter<PanelRuntime, EqFieldWrite>({
    insert:
        (_panel, { field, index, target, text }) =>
        (source, anchor, layout, dialect) =>
            computeEqSourceEdit(
                source,
                anchor,
                target,
                { field, index, kind: 'set', text },
                layout,
                dialect,
            ),
    locate: (_panel, writes, source, anchor, dialect) =>
        eqLiteralSpans(source, anchor, writes, dialect),
    moduleType: EQ_MODULE_TYPE,
    pendingWrites: (panel) =>
        [...panel.pendingCode].flatMap(([section, fields]) => {
            const { index, list } = parseSectionKey(section);
            const count = sectionLists(panel.params)[list]?.length ?? 0;
            const target = listTarget(panel, list, count);
            return (Object.keys(fields) as EqField[]).map((field) => ({
                field,
                index,
                key: `${section}:${field}`,
                target,
                text: fields[field]!,
            }));
        }),
    restructured(_ctx, panel) {
        panel.modulated = paramsAreModulated(panel.params);
    },
    toSessionCommit(_panel, writes, anchor) {
        if (writes.length === 0) {
            return null;
        }
        return {
            anchorOffset: anchor.anchorOffset,
            anchorRelPos: anchor.anchorRelPos,
            bufferPath: anchor.bufferPath,
            kind: 'eq',
            ops: writes.map((w) => ({
                field: w.field,
                index: w.index,
                kind: 'set',
                value: serializeEqField(w.text),
            })),
            target: writes[0].target,
        };
    },
    unsupported: 'sections are not an array literal — live only',
});
