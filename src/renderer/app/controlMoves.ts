import type { CodeStyle } from '@shoreline/lang';
import type { LiveControlAnchor } from '../../shared/playingControls';
import type {
    SemanticControlIntent,
    SerializedEqOp,
    SerializedKeyframesOp,
} from '../../shared/sessionTypes';

type InlineIntent = Extract<
    SemanticControlIntent,
    { kind: 'eq' | 'keyframes' }
>;

/** What `op` sets, or null for one that reshapes the call's list. */
function valueSetBy(op: SerializedEqOp | SerializedKeyframesOp): unknown {
    switch (op.kind) {
        case 'set':
            return [op.index, op.field];
        case 'setLiteral':
            return [op.index, op.field, op.lane ?? 0];
        case 'structural':
            return op.op.kind === 'curve' ? [op.op.index, op.op.kind] : null;
        default:
            return null;
    }
}

export const isInline = (
    intent: SemanticControlIntent,
): intent is InlineIntent =>
    intent.kind === 'eq' || intent.kind === 'keyframes';

/** The EQ or keyframes call that `intent` edits, as a key. */
export const callOf = (intent: InlineIntent): string =>
    JSON.stringify([intent.kind, intent.anchorRelPos ?? intent.anchorOffset]);

/**
 * Whether `intent` changes which sections, lanes or keyframes there are, so that
 * the indices of a move before it mean others in one after it.
 */
export function reshapesList(intent: SemanticControlIntent): boolean {
    return (
        (intent.kind === 'eq' && intent.laneOp !== undefined) ||
        (isInline(intent) && intent.ops.some((op) => valueSetBy(op) === null))
    );
}

/** What a control intent edits, without the value it sets. */
export function controlIdentity(intent: SemanticControlIntent): unknown {
    switch (intent.kind) {
        case 'slider':
        case 'button':
        case 'groupCollapse':
            return [intent.kind, intent.group, intent.label];
        case 'tempo':
            return [intent.kind];
        case 'mixer': {
            const { action } = intent;
            return [
                intent.kind,
                intent.trackKey,
                intent.main,
                action.type,
                action.type === 'state' ? action.prop : undefined,
                'target' in action ? action.target : undefined,
                'level' in action ? action.level : undefined,
            ];
        }
        case 'eq':
            return [
                callOf(intent),
                intent.target,
                reshapesList(intent) && [intent.laneOp, intent.ops],
            ];
        case 'keyframes':
            return [
                callOf(intent),
                intent.expectedCount,
                reshapesList(intent) && intent.ops,
            ];
        default:
            return intent;
    }
}

/** `ops` after those of `earlier` whose values they do not set again. */
function withEarlier<T extends SerializedEqOp | SerializedKeyframesOp>(
    earlier: readonly T[],
    ops: readonly T[],
): T[] {
    const set = new Set(ops.map((op) => JSON.stringify(valueSetBy(op))));
    return [
        ...earlier.filter((op) => !set.has(JSON.stringify(valueSetBy(op)))),
        ...ops,
    ];
}

/** `intent` with what `earlier`, a move of the same control, set besides. */
function mergedIntent(
    earlier: SemanticControlIntent,
    intent: SemanticControlIntent,
): SemanticControlIntent {
    if (earlier.kind === 'eq' && intent.kind === 'eq') {
        return { ...intent, ops: withEarlier(earlier.ops, intent.ops) };
    }
    if (earlier.kind === 'keyframes' && intent.kind === 'keyframes') {
        return { ...intent, ops: withEarlier(earlier.ops, intent.ops) };
    }
    return intent;
}

/** A move of a control, or all the steps of one. */
export interface ControlMove {
    intent: SemanticControlIntent;
    /** Its call as it was before the first step. */
    liveAnchor: LiveControlAnchor | undefined;
    /** When the last step was made. */
    madeAt: number;
    style: CodeStyle | undefined;
}

/** The moves of each control since they were last taken, a drag as one move. */
export class ControlMoves {
    private readonly moves = new Map<string, ControlMove>();

    /** Adds a step of a control's move, whose key it returns. */
    add(move: ControlMove): string {
        const key = JSON.stringify(controlIdentity(move.intent));
        const earlier = this.moves.get(key);
        this.moves.delete(key);
        this.moves.set(
            key,
            earlier
                ? {
                      ...move,
                      intent: mergedIntent(earlier.intent, move.intent),
                      liveAnchor: earlier.liveAnchor,
                  }
                : move,
        );
        return key;
    }

    /** Whether an EQ or keyframes call other than `call` has moved. */
    hasOtherCall(call: string): boolean {
        return [...this.moves.values()].some(
            ({ intent }) => isInline(intent) && callOf(intent) !== call,
        );
    }

    /** Takes the move of control `key`, if it has made one. */
    take(key: string): ControlMove | undefined {
        const move = this.moves.get(key);
        this.moves.delete(key);
        return move;
    }

    /** Takes every move, the one that ended first before the others. */
    takeAll(): ControlMove[] {
        const all = [...this.moves.values()];
        this.moves.clear();
        return all;
    }
}
