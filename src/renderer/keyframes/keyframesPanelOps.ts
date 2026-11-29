/**
 * What the keyframe editor's controls do. A drag updates the running module
 * and writes the same quantized values into the code. Adding, removing or
 * splitting a keyframe changes the engine only once the code holds the
 * change too, so code and panel indices stay aligned.
 */
import { KEYFRAMES_MODULE_TYPE } from '../../shared/dsl/keyframesPanelTypes';
import * as writer from '../inlinePanel/codeWriter';
import type { ChangePhase } from '../inlinePanel/gestures';
import { type Curve, resolvePositions } from './keyframesMath';
import {
    type RawKeyframe,
    decodeKeyframes,
    encodeCurve,
    encodeKeyframe,
    formatNumber,
    laneCount,
    quantizeCurve,
    quantizePosition,
    quantizeVolts,
    viewLane,
} from './keyframesModel';
import {
    type KeyframeMove,
    type KeyframesPanel,
    type KeyframesPanelContext,
    NOTICES,
} from './keyframesPanelRuntime';
import {
    type KeyframesSourceOp,
    computeKeyframesSourceEdit,
} from './keyframesSourceEdit';

export function editable(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
): boolean {
    return panel.def.sourceLocation !== undefined && ctx.setup?.model != null;
}

function sendEngine(ctx: KeyframesPanelContext, panel: KeyframesPanel): void {
    ctx.setModuleParam(
        panel.def.moduleId,
        KEYFRAMES_MODULE_TYPE,
        panel.params,
    ).catch((err) => {
        console.error('Keyframes panel update failed:', err);
    });
}

function applySourceOp(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    op: KeyframesSourceOp,
    closeUndo = true,
): boolean {
    const count = panel.params.keyframes.length;
    return writer.applyEdit(
        ctx,
        panel,
        NOTICES,
        (source, anchor, layout) =>
            computeKeyframesSourceEdit(source, anchor, count, op, layout),
        closeUndo,
    );
}

/** Write pending literals now; `endGesture` closes the undo step. */
export function flushCode(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    endGesture: boolean,
): void {
    writer.cancelCodeTimer(panel);
    if (panel.pendingCode.size > 0) {
        panel.lastCodeWrite = performance.now();
        const pending = [...panel.pendingCode];
        panel.pendingCode.clear();
        for (const [index, code] of pending) {
            if (code.value) {
                applySourceOp(
                    ctx,
                    panel,
                    {
                        index,
                        kind: 'value',
                        lane: code.value.lane,
                        value: code.value.text,
                    },
                    false,
                );
            }
            if (code.position !== undefined) {
                applySourceOp(
                    ctx,
                    panel,
                    { index, kind: 'position', position: code.position },
                    false,
                );
            }
            if (code.curve !== undefined) {
                applySourceOp(
                    ctx,
                    panel,
                    { curve: code.curve, index, kind: 'curve' },
                    false,
                );
            }
        }
    }
    if (endGesture) {
        ctx.setup?.model?.pushStackElement();
    }
}

function edit(ctx: KeyframesPanelContext, panel: KeyframesPanel): void {
    panel.lastEditSeq = ctx.nextEditSeq();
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
        edit(ctx, panel);
        writer.scheduleEngine(panel, () => sendEngine(ctx, panel));
        if (editable(ctx, panel)) {
            panel.pendingCode.set(index, pending);
        }
    }
    if (editable(ctx, panel)) {
        if (phase === 'commit') {
            flushCode(ctx, panel, true);
        } else {
            writer.scheduleCode(panel, () => flushCode(ctx, panel, false));
        }
    }
    ctx.render(panel);
}

/**
 * Apply a structural op to the code first when the panel can edit it; the
 * engine follows only once the code holds the change.
 */
function structural(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    op: KeyframesSourceOp,
    apply: () => void,
): void {
    flushCode(ctx, panel, false);
    if (editable(ctx, panel) && !applySourceOp(ctx, panel, op)) {
        ctx.render(panel);
        return;
    }
    apply();
    edit(ctx, panel);
    writer.sendEngineNow(panel, () => sendEngine(ctx, panel));
    ctx.render(panel);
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
        if (panel.selected !== null) {
            panel.selected =
                panel.selected === index
                    ? null
                    : panel.selected > index
                      ? panel.selected - 1
                      : panel.selected;
        }
    });
}

/** Code for a curve change: written on a throttle, or now on `commit`. */
function curveEdited(
    ctx: KeyframesPanelContext,
    panel: KeyframesPanel,
    phase: ChangePhase,
): void {
    edit(ctx, panel);
    writer.scheduleEngine(panel, () => sendEngine(ctx, panel));
    if (editable(ctx, panel)) {
        if (phase === 'commit') {
            flushCode(ctx, panel, true);
        } else {
            writer.scheduleCode(panel, () => flushCode(ctx, panel, false));
        }
    }
    ctx.render(panel);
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
    // A segment bent back to 0 is straight, written without a curve.
    const q = quantizeCurve(curve);
    const c = q.kind === 'bend' && q.bend === 0 ? null : q;
    store(panel, index, { ...kf, curve: c && encodeCurve(c) });
    if (editable(ctx, panel)) {
        panel.pendingCode.set(index, {
            ...panel.pendingCode.get(index),
            curve: c,
        });
    }
    curveEdited(ctx, panel, phase);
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
    flushCode(ctx, panel, true);
    panel.lane = lane;
    ctx.render(panel);
}
