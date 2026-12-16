/** How a keyframe panel's changes reach the running module and the code. */
import {
    computeKeyframesSourceEdit,
    type KeyframeLiteral,
    keyframeLiteralSpans,
} from '@shoreline/lang';

import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import type { LiteralWrite } from '../app/editGesture';
import { PanelWriter } from '../inlinePanel/codeWriter';
import { isStraight } from './keyframesCurve';
import { decodeKeyframe, encodeCurve, formatNumber } from './keyframesModel';
import type {
    KeyframesPanel,
    PendingKeyframeCode,
} from './keyframesPanelRuntime';

type KeyframeWrite = KeyframeLiteral & LiteralWrite;

/** What writes a keyframe's pending code, one number at a time. */
function keyframeWrites(
    index: number,
    { curve, position, value }: PendingKeyframeCode,
): KeyframeWrite[] {
    const writes: KeyframeWrite[] = [];
    if (value) {
        writes.push({
            key: `${index}:value:${value.lane}`,
            op: { index, kind: 'value', lane: value.lane },
            part: 0,
            parts: 1,
            text: () => value.text,
        });
    }
    if (position !== undefined) {
        writes.push({
            key: `${index}:position`,
            op: { index, kind: 'position', position },
            part: 0,
            parts: 1,
            text: () => position,
        });
    }
    if (curve) {
        const numbers = [encodeCurve(curve)].flat().map(formatNumber);
        numbers.forEach((number, part) =>
            writes.push({
                key: `${index}:curve:${numbers.length}:${part}`,
                op: {
                    index,
                    kind: 'curve',
                    numbers: isStraight(curve) ? null : numbers,
                },
                part,
                parts: numbers.length,
                text: () => number,
            }),
        );
    }
    return writes;
}

export const keyframesWriter = new PanelWriter<KeyframesPanel, KeyframeWrite>({
    /** A straight curve is written as no curve at all. */
    finish(ctx, panel) {
        const { keyframes } = panel.params;
        for (const index of panel.curved) {
            if (
                index < keyframes.length &&
                decodeKeyframe(keyframes[index]).curve === null
            ) {
                keyframesWriter.applyEdit(
                    ctx,
                    panel,
                    (source, anchor, layout) =>
                        computeKeyframesSourceEdit(
                            source,
                            anchor,
                            keyframes.length,
                            { index, kind: 'curve', numbers: null },
                            layout,
                        ),
                    true,
                );
            }
        }
        panel.curved.clear();
    },
    insert:
        (panel, { op }) =>
        (source, anchor, layout) =>
            computeKeyframesSourceEdit(
                source,
                anchor,
                panel.params.keyframes.length,
                op,
                layout,
            ),
    locate: (panel, writes, source, anchor) =>
        keyframeLiteralSpans(
            source,
            anchor,
            panel.params.keyframes.length,
            writes,
        ),
    moduleType: KEYFRAMES_MODULE_TYPE,
    pendingWrites: (panel) =>
        [...panel.pendingCode].flatMap(([index, code]) => {
            if (code.curve) {
                panel.curved.add(index);
            }
            return keyframeWrites(index, code);
        }),
    toSessionCommit(_panel, writes, bufferPath, callIndex) {
        if (writes.length === 0) {
            return null;
        }
        return {
            bufferPath,
            callIndex,
            kind: 'keyframes',
            ops: writes.map((w) => {
                if (w.op.kind === 'curve' && w.op.numbers === null) {
                    return { kind: 'structural', op: w.op };
                }
                if (w.op.kind === 'value') {
                    return {
                        field: 'value',
                        index: w.op.index,
                        kind: 'setLiteral',
                        lane: w.op.lane,
                        text: w.text("'"),
                    };
                }
                if (w.op.kind === 'position') {
                    return {
                        field: 'position',
                        index: w.op.index,
                        kind: 'setLiteral',
                        text: w.text("'"),
                    };
                }
                return {
                    field: 'curve',
                    index: w.op.index,
                    kind: 'setLiteral',
                    part: w.part,
                    parts: w.parts,
                    text: w.text("'"),
                };
            }),
        };
    },
    unsupported: 'not a literal the panel can rewrite — live only',
});
