/** How an EQ panel's changes reach the running module and the code. */
import {
    computeEqSourceEdit,
    type EqField,
    type EqListTarget,
    eqLiteralSpans,
} from '@shoreline/lang';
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

export const eqWriter = new PanelWriter<PanelRuntime, EqFieldWrite>({
    insert:
        (_panel, { field, index, target, text }) =>
        (source, anchor, layout) =>
            computeEqSourceEdit(
                source,
                anchor,
                target,
                { field, index, kind: 'set', text },
                layout,
            ),
    locate: (_panel, writes, source, anchor) =>
        eqLiteralSpans(source, anchor, writes),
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
    toSessionCommit(_panel, writes, bufferPath, callIndex) {
        if (writes.length === 0) {
            return null;
        }
        return {
            bufferPath,
            callIndex,
            kind: 'eq',
            ops: writes.map((w) => {
                const raw = w.text("'");
                const quoted =
                    raw.length >= 2 &&
                    ((raw.startsWith("'") && raw.endsWith("'")) ||
                        (raw.startsWith('"') && raw.endsWith('"')));
                return {
                    field: w.field,
                    index: w.index,
                    kind: 'set',
                    value: quoted
                        ? { quoted: true, text: raw.slice(1, -1) }
                        : { text: raw },
                };
            }),
            target: writes[0].target,
        };
    },
    unsupported: 'sections are not an array literal — live only',
});
