import {
    isIdentifier,
    readPatchTree,
    walkAst,
    type PatchDocumentTree,
    type PatchSlotNode,
} from '@shoreline/lang';
import {
    computeSemanticControlCommit,
    type ControlCommitOptions,
} from './controlCommit';
import type {
    SemanticControlIntent,
    SessionControlApplyEvent,
} from './sessionTypes';

/** Whether `intent` already applied live to audio (not a code-only edit). */
export function isLiveAppliedControlIntent(
    intent: SemanticControlIntent,
): boolean {
    if (intent.kind === 'groupCollapse' || intent.kind === 'scope') {
        return false;
    }
    if (
        (intent.kind === 'mixer' || intent.kind === 'slider') &&
        intent.codeOnly === true
    ) {
        return false;
    }
    return true;
}

/**
 * An inline `$eq`/`eq` or `$keyframes` call site: its anchor offset and the
 * source text of the expression a `.eq(...)` is called on (empty otherwise).
 */
interface InlineCall {
    offset: number;
    receiver: string;
}

/** Every `$eq`/`eq` or `$keyframes` call in a patch. */
function findInlineCalls(
    { parsed, source }: PatchDocumentTree,
    kind: 'eq' | 'keyframes',
): InlineCall[] {
    const calls: InlineCall[] = [];
    walkAst(parsed.program, (node) => {
        if (node.type !== 'CallExpression') {
            return;
        }
        if (kind === 'eq') {
            if (isIdentifier(node.callee) && node.callee.name === '$eq') {
                calls.push({ offset: node.start, receiver: '' });
                return;
            }
            if (
                node.callee.type === 'MemberExpression' &&
                !node.callee.computed &&
                isIdentifier(node.callee.property) &&
                node.callee.property.name === 'eq'
            ) {
                const { object } = node.callee;
                calls.push({
                    offset: node.callee.property.start,
                    receiver: source.slice(object.start, object.end),
                });
            }
        } else if (
            isIdentifier(node.callee) &&
            node.callee.name === '$keyframes'
        ) {
            calls.push({ offset: node.start, receiver: '' });
        }
    });
    return calls;
}

/** The live buffer an `eq`/`keyframes` intent was made in, and its call anchor there. */
export interface LiveControlAnchor {
    source: string;
    offset: number;
}

/**
 * Where the call at `live` is in what plays: the call with the same ordinal
 * among the inline calls of its slot. Null when that slot does not play, or
 * plays with other inline calls or ones called on other expressions, since an
 * unplayed edit then leaves the ordinal pointing at another call.
 */
function playingAnchorOf(
    playing: PatchDocumentTree,
    playingCalls: readonly InlineCall[],
    kind: 'eq' | 'keyframes',
    live: LiveControlAnchor,
): number | null {
    const tree = readPatchTree(live.source);
    const slot = tree.slots.find(
        ({ span }) => span.start <= live.offset && live.offset < span.end,
    );
    const played = slot && playing.byId.get(slot.id);
    if (!played) {
        return null;
    }
    const within = (calls: readonly InlineCall[], { span }: PatchSlotNode) =>
        calls.filter(({ offset }) => offset >= span.start && offset < span.end);
    const now = within(findInlineCalls(tree, kind), slot);
    const was = within(playingCalls, played);
    const at = now.findLastIndex(({ offset }) => offset <= live.offset);
    const isSame =
        was.length === now.length &&
        was.every(({ receiver }, i) => receiver === now[i].receiver);
    return at !== -1 && isSame ? was[at].offset : null;
}

export interface PlayingControlOptions extends Pick<
    ControlCommitOptions,
    'fromTrackOverride' | 'style'
> {
    liveAnchor?: LiveControlAnchor;
}

/**
 * What plays once a control moves: the patch `playing` with `intent` written in
 * it, or null when that leaves it as it is. An `eq`/`keyframes` intent edits
 * the call at `liveAnchor` when given, and otherwise only a call that is the
 * sole one accepting its ops, never a guess between several.
 */
export function withControlPlaying(
    playing: string,
    intent: SemanticControlIntent,
    { liveAnchor, ...options }: PlayingControlOptions = {},
): string | null {
    if (!isLiveAppliedControlIntent(intent)) {
        return null;
    }
    const commit = (commitOptions: ControlCommitOptions): string | null => {
        const { nextSource, result } = computeSemanticControlCommit(
            playing,
            intent,
            commitOptions,
        );
        return result.applied &&
            nextSource !== undefined &&
            nextSource !== playing
            ? nextSource
            : null;
    };
    if (intent.kind !== 'eq' && intent.kind !== 'keyframes') {
        return commit(options);
    }
    const tree = readPatchTree(playing);
    const calls = findInlineCalls(tree, intent.kind);
    const anchors = liveAnchor
        ? [playingAnchorOf(tree, calls, intent.kind, liveAnchor)]
        : calls.map(({ offset }) => offset);
    const written = anchors.flatMap((resolvedAnchor) => {
        const next =
            resolvedAnchor === null
                ? null
                : commit({ ...options, resolvedAnchor });
        return next === null ? [] : [next];
    });
    return written.length === 1 ? written[0] : null;
}

/** Whether `event` is a mid-drag update rather than the gesture's final value. */
export function isLiveControlApplyEvent(
    event: SessionControlApplyEvent,
): boolean {
    return (
        (event.kind === 'slider' ||
            event.kind === 'mixer' ||
            event.kind === 'inlinePanel') &&
        event.live === true
    );
}

/**
 * Convert a live `SessionControlApplyEvent` into the equivalent
 * `SemanticControlIntent`, for live code preview or for writing it in what plays.
 */
export function controlApplyEventToIntent(
    event: SessionControlApplyEvent,
): SemanticControlIntent | null {
    if (event.kind === 'slider') {
        return {
            bufferPath: event.bufferPath,
            group: event.group,
            kind: 'slider',
            label: event.label,
            value: event.value,
        };
    }
    if (event.kind === 'button') {
        if (event.mode !== 'toggle') {
            return null;
        }
        return {
            bufferPath: event.bufferPath,
            group: event.group,
            kind: 'button',
            label: event.label,
            pressed: event.pressed,
        };
    }
    if (event.kind === 'mixer') {
        return {
            action: event.action,
            bufferPath: event.bufferPath,
            kind: 'mixer',
            main: event.main,
            trackKey: event.trackKey,
        };
    }
    if (event.kind === 'inlinePanel' && event.previewIntent) {
        return event.previewIntent;
    }
    return null;
}
