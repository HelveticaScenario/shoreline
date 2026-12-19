/** How a keyframe panel's changes reach the running module and the code. */
import {
    computeKeyframesSourceEdit,
    type KeyframeLiteral,
    keyframeLiteralSpans,
} from '@shoreline/lang';

import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import type { SerializedKeyframesOp } from '../../shared/sessionTypes';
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
                    (source, anchor, layout, dialect) =>
                        computeKeyframesSourceEdit(
                            source,
                            anchor,
                            keyframes.length,
                            { index, kind: 'curve', numbers: null },
                            layout,
                            dialect,
                        ),
                    true,
                );
            }
        }
        panel.curved.clear();
    },
    insert:
        (panel, { op }) =>
        (source, anchor, layout, dialect) =>
            computeKeyframesSourceEdit(
                source,
                anchor,
                panel.params.keyframes.length,
                op,
                layout,
                dialect,
            ),
    locate: (panel, writes, source, anchor, dialect) =>
        keyframeLiteralSpans(
            source,
            anchor,
            panel.params.keyframes.length,
            writes,
            dialect,
        ),
    moduleType: KEYFRAMES_MODULE_TYPE,
    pendingWrites: (panel) =>
        [...panel.pendingCode].flatMap(([index, code]) =>
            keyframeWrites(index, code),
        ),
    toSessionCommit(panel, writes, anchor, isPreview) {
        if (!isPreview) {
            panel.curved.clear();
        }
        if (writes.length === 0) {
            return null;
        }
        const ops: SerializedKeyframesOp[] = [];
        const seenCurveIndices = new Set<number>();
        for (const w of writes) {
            if (w.op.kind === 'curve') {
                if (seenCurveIndices.has(w.op.index)) {
                    continue;
                }
                seenCurveIndices.add(w.op.index);
                ops.push({ kind: 'structural', op: w.op });
            } else if (w.op.kind === 'value') {
                ops.push({
                    field: 'value',
                    index: w.op.index,
                    kind: 'setLiteral',
                    lane: w.op.lane,
                    text: w.text("'"),
                });
            } else {
                ops.push({
                    field: 'position',
                    index: w.op.index,
                    kind: 'setLiteral',
                    text: w.text("'"),
                });
            }
        }
        return {
            anchorOffset: anchor.anchorOffset,
            anchorRelPos: anchor.anchorRelPos,
            bufferPath: anchor.bufferPath,
            expectedCount: panel.params.keyframes.length,
            kind: 'keyframes',
            ops,
        };
    },
    unsupported: 'not a literal the panel can rewrite — live only',
});
