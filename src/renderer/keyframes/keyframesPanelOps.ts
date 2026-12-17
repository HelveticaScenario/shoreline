/**
 * What the keyframe editor's controls do. A drag updates the running module
 * and writes the same quantized values into the code. Adding, removing or
 * splitting a keyframe changes the engine only once the code holds the
 * change too, so code and panel indices stay aligned.
 */
import {
    computeKeyframesSourceEdit,
    type KeyframesSourceOp,
} from '@shoreline/lang';
import {
    type ComputeEdit,
    editable,
    indexAfterRemoval,
} from '../inlinePanel/codeWriter';
import type { ChangePhase } from '../inlinePanel/gestures';
import { type Curve, isStraight } from './keyframesCurve';
import { resolvePositions, valueAt } from './keyframesMath';
import {
    type RawKeyframe,
    decodeKeyframe,
    decodeKeyframes,
    encodeCurve,
    encodeKeyframe,
    formatNumber,
    laneCount,
    quantizeCurve,
    quantizePosition,
    quantizeVolts,
    viewLane,
    wraps,
} from './keyframesModel';
import {
    clearLocalControlsDiverged,
    isInMultiplayerSession,
    markLocalControlsDiverged,
    modelUriToSessionBufferPath,
    sendSessionLiveControl,
} from '../session/sessionBridge';
import { keyframesWriter } from './keyframesCodeWriter';
import type {
    KeyframeMove,
    KeyframesPanel,
    KeyframesPanelContext,
} from './keyframesPanelRuntime';
import {
    cellAt,
    mergeStroke,
    paint,
    penGrid,
    strokeKeyframes,
} from './keyframesPen';

function sourceEdit(op: KeyframesSourceOp, count: number): ComputeEdit {
    return (source, anchor, layout, dialect) =>
        computeKeyframesSourceEdit(source, anchor, count, op, layout, dialect);
}

function keyframeAt(panel: KeyframesPanel, index: number): RawKeyframe | null {
    return decodeKeyframes(panel.params)[index] ?? null;
}

function store(panel: KeyframesPanel, index: number, kf: RawKeyframe): void {
    panel.params.keyframes[index] = encodeKeyframe(kf);
}

/** Where keyframe `index` may move: between its neighbours. */
function positionBounds(
    panel: KeyframesPanel,
    index: number,
): [number, number] {
    const positions = resolvePositions(
        decodeKeyframes(panel.params).map((k) => k.position),
    );
    return [positions[index - 1] ?? 0, positions[index + 1] ?? 1];
}

export function moveKeyframe(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    index: number,
    move: KeyframeMove,
    phase: ChangePhase,
): void {
    const kf = keyframeAt(panel, index);
    if (!kf) {
        return;
    }
    const view = viewLane(panel.params, panel.lane, panel.live)[index];
    const pending = panel.pendingCode.get(index) ?? {};
    let changed = false;
    if (move.value !== undefined && !view.driven) {
        const v = quantizeVolts(move.value);
        if (Array.isArray(kf.value)) {
            const lanes = [...kf.value];
            lanes[panel.lane % lanes.length] = v;
            kf.value = lanes;
        } else {
            kf.value = v;
        }
        pending.value = { lane: panel.lane, text: formatNumber(v) };
        changed = true;
    }
    if (move.position !== undefined) {
        const [lo, hi] = positionBounds(panel, index);
        const p = quantizePosition(Math.min(hi, Math.max(lo, move.position)));
        kf.position = p;
        pending.position = formatNumber(p);
        changed = true;
    }
    if (changed) {
        store(panel, index, kf);
        if (editable(ctx, panel)) {
            panel.pendingCode.set(index, pending);
        }
    }
    keyframesWriter.gestureEdited(ctx, panel, phase, changed);
}

/** Apply `op` to the code, then `apply` to the params. */
function structural(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    op: KeyframesSourceOp,
    apply: () => void,
): void {
    const { length } = panel.params.keyframes;
    keyframesWriter.structural(
        ctx,
        panel,
        sourceEdit(op, length),
        apply,
        (anchor) => ({
            anchorOffset: anchor.anchorOffset,
            anchorRelPos: anchor.anchorRelPos,
            bufferPath: anchor.bufferPath,
            expectedCount: length,
            kind: 'keyframes',
            ops: [{ kind: 'structural', op }],
        }),
    );
}

export function addKeyframe(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    position: number,
    value: number,
): void {
    const keyframes = decodeKeyframes(panel.params);
    const positions = resolvePositions(keyframes.map((k) => k.position));
    const index = positions.filter((p) => p <= position).length;
    // A list spaced evenly throughout stays that way.
    const spaced =
        keyframes.length > 0 && keyframes.every((k) => k.position === null);
    const p = spaced ? null : quantizePosition(position);
    const v = quantizeVolts(value);
    structural(
        ctx,
        panel,
        {
            index,
            kind: 'add',
            position: p === null ? null : formatNumber(p),
            value: formatNumber(v),
        },
        () => {
            panel.params.keyframes.splice(
                index,
                0,
                encodeKeyframe({ curve: null, position: p, value: v }),
            );
            panel.selected = index;
        },
    );
}

export function removeKeyframe(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    index: number,
): void {
    if (panel.params.keyframes.length <= 1 || !keyframeAt(panel, index)) {
        return;
    }
    structural(ctx, panel, { index, kind: 'remove' }, () => {
        panel.params.keyframes.splice(index, 1);
        panel.selected = indexAfterRemoval(panel.selected, index);
    });
}

export function setCurve(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    index: number,
    curve: Curve,
    phase: ChangePhase,
): void {
    const kf = keyframeAt(panel, index);
    if (!kf) {
        return;
    }
    const q = quantizeCurve(curve);
    store(panel, index, {
        ...kf,
        curve: isStraight(q) ? null : encodeCurve(q),
    });
    if (editable(ctx, panel)) {
        panel.curved.add(index);
        panel.pendingCode.set(index, {
            ...panel.pendingCode.get(index),
            curve: q,
        });
    }
    keyframesWriter.gestureEdited(ctx, panel, phase, true);
}

export function setWrap(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    wrap: boolean,
): void {
    structural(ctx, panel, { kind: 'wrap', wrap }, () => {
        panel.params.wrap = wrap;
    });
}

/**
 * Paint the cell under `position` at `volts`. The engine plays each step of
 * the stroke; its end writes the whole list into the code at once.
 */
export function drawStroke(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    position: number,
    volts: number,
    phase: ChangePhase,
): void {
    if (!panel.stroke) {
        keyframesWriter.flush(ctx, panel, true);
        const base = [...panel.params.keyframes];
        panel.stroke = {
            base,
            cells: new Map(),
            last: null,
            positions: resolvePositions(
                decodeKeyframes(panel.params).map((k) => k.position),
            ),
        };
        panel.selected = null;
    }
    const stroke = panel.stroke;
    const grid = penGrid(panel.grid);
    if (phase === 'move') {
        paint(stroke, cellAt(position, grid), quantizeVolts(volts));
    }
    const before = viewLane(
        { ...panel.params, keyframes: stroke.base },
        panel.lane,
        panel.live,
    );
    const entries = mergeStroke(
        stroke.positions,
        strokeKeyframes(stroke, grid, panel.pen.mode),
        (p) => quantizeVolts(valueAt(before, p, wraps(panel.params))),
    );
    panel.params.keyframes = entries.map((e) =>
        e.keep === undefined
            ? [e.value, e.position]
            : encodeKeyframe({
                  ...decodeKeyframe(stroke.base[e.keep]),
                  position: e.position,
              }),
    );
    const sessionBuf =
        isInMultiplayerSession() &&
        ctx.setup?.model != null &&
        !ctx.setup.model.isDisposed()
            ? modelUriToSessionBufferPath(ctx.setup.model.uri)
            : null;
    if (phase === 'commit') {
        panel.stroke = null;
        if (editable(ctx, panel)) {
            const op: KeyframesSourceOp = {
                entries: entries.map((e) =>
                    e.keep === undefined
                        ? {
                              text: `[${formatNumber(e.value)}, ${formatNumber(e.position)}]`,
                          }
                        : { keep: e.keep, position: formatNumber(e.position) },
                ),
                kind: 'rewrite',
            };
            const { length } = stroke.base;
            keyframesWriter.applyEdit(
                ctx,
                panel,
                sourceEdit(op, length),
                false,
                (anchor) => ({
                    anchorOffset: anchor.anchorOffset,
                    anchorRelPos: anchor.anchorRelPos,
                    bufferPath: anchor.bufferPath,
                    expectedCount: length,
                    kind: 'keyframes',
                    ops: [{ kind: 'structural', op }],
                }),
            );
        }
        keyframesWriter.sendEngineNow(ctx, panel);
        if (sessionBuf !== null) {
            const params: Record<string, unknown> = {
                keyframes: structuredClone(panel.params.keyframes),
            };
            if (typeof panel.params.wrap === 'boolean') {
                params.wrap = panel.params.wrap;
            }
            sendSessionLiveControl({
                bufferPath: sessionBuf,
                kind: 'inlinePanel',
                panelIndex: panel.index,
                panelKind: 'keyframes',
                params,
            });
            clearLocalControlsDiverged();
        }
    } else {
        if (sessionBuf !== null) {
            markLocalControlsDiverged();
        }
        keyframesWriter.scheduleEngine(ctx, panel);
    }
    ctx.render(panel);
}

export function splitKeyframe(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    index: number,
): void {
    const keyframes = decodeKeyframes(panel.params);
    const kf = keyframes[index];
    const lanes = laneCount(keyframes, panel.live);
    if (!kf || Array.isArray(kf.value) || lanes < 2) {
        return;
    }
    structural(ctx, panel, { index, kind: 'split', lanes }, () => {
        store(panel, index, {
            ...kf,
            value: Array.from({ length: lanes }, () => kf.value),
        });
    });
}

export function selectLane(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    lane: number,
): void {
    keyframesWriter.flush(ctx, panel, true);
    panel.lane = lane;
    ctx.render(panel);
}
