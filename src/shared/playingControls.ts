import {
    isIdentifier,
    outerRange,
    readPatchTree,
    slotKeyOf,
    surePairOf,
    walkAst,
    type PatchDocumentTree,
    type SourceSpan,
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
        (intent.kind === 'button' ||
            intent.kind === 'mixer' ||
            intent.kind === 'slider') &&
        intent.codeOnly === true
    ) {
        return false;
    }
    return true;
}

/** An inline `$eq`/`eq` or `$keyframes` call. */
interface InlineCall {
    /** Its anchor in the patch. */
    readonly offset: number;
    /** Its code, with what it is called on, less any other such call in it. */
    readonly sourceText: string;
}

/** Every `$eq`/`eq` or `$keyframes` call in `span` of a patch, in order. */
function inlineCallsIn(
    { parsed, source }: PatchDocumentTree,
    kind: 'eq' | 'keyframes',
    span: SourceSpan = { end: source.length, start: 0 },
): InlineCall[] {
    const calls: { offset: number; own: SourceSpan; start: number }[] = [];
    walkAst(parsed.program, (node) => {
        if (
            node.type !== 'CallExpression' ||
            node.start < span.start ||
            node.end > span.end
        ) {
            return;
        }
        const { callee, end, start } = node;
        const isMethod = callee.type === 'MemberExpression' && !callee.computed;
        const name = isMethod ? callee.property : callee;
        if (
            isIdentifier(name) &&
            name.name === (isMethod ? kind : `$${kind}`)
        ) {
            const ownStart = isMethod ? outerRange(callee.object).end : start;
            calls.push({
                offset: name.start,
                own: { end, start: ownStart },
                start,
            });
        }
    });
    calls.sort((a, b) => a.offset - b.offset);
    return calls.map(({ offset, own, start }) => {
        let sourceText = '';
        let at = start;
        for (const { own: other } of calls) {
            if (other !== own && at <= other.start && other.end <= own.end) {
                sourceText += source.slice(at, other.start);
                at = other.end;
            }
        }
        return { offset, sourceText: sourceText + source.slice(at, own.end) };
    });
}

/**
 * The live buffer an `eq`/`keyframes` intent was made in, before the intent is
 * written there, and its call anchor in it.
 */
export interface LiveControlAnchor {
    source: string;
    offset: number;
}

/**
 * Where the call at `live` is in what plays, or null when it does not play or
 * unplayed edits leave more than one call that it could be.
 */
function playingAnchorOf(
    playing: PatchDocumentTree,
    kind: 'eq' | 'keyframes',
    live: LiveControlAnchor,
): number | null {
    const tree = readPatchTree(live.source);
    const slot = tree.slots.find(
        ({ span }) => span.start <= live.offset && live.offset < span.end,
    );
    if (!slot) {
        return null;
    }
    const key = slotKeyOf(slot.id);
    const repeats = ({ slots }: PatchDocumentTree) =>
        slots.filter(({ id }) => slotKeyOf(id) === key);
    const played = surePairOf(repeats(playing), repeats(tree), slot);
    const now = inlineCallsIn(tree, kind, slot.span);
    const call = now.findLast(({ offset }) => offset <= live.offset);
    if (!played || !call) {
        return null;
    }
    const was = inlineCallsIn(playing, kind, played.span);
    return surePairOf(was, now, call)?.offset ?? null;
}

/** Which of the `kind` calls of `playing` the one at `live` is, if that is sure. */
export function playingCallIndex(
    playing: string,
    kind: 'eq' | 'keyframes',
    live: LiveControlAnchor,
): number | null {
    const tree = readPatchTree(playing);
    const anchor = playingAnchorOf(tree, kind, live);
    return anchor === null
        ? null
        : inlineCallsIn(tree, kind).findIndex(
              ({ offset }) => offset === anchor,
          );
}

/** The anchor in `playing` of its `kind` call number `index`. */
export function playingCallAt(
    playing: string,
    kind: 'eq' | 'keyframes',
    index: number,
): LiveControlAnchor | undefined {
    const call = inlineCallsIn(readPatchTree(playing), kind).at(index);
    return call && { offset: call.offset, source: playing };
}

export interface PlayingControlOptions extends Pick<
    ControlCommitOptions,
    'style'
> {
    liveAnchor?: LiveControlAnchor;
}

/**
 * What plays once a control moves: the patch `playing` with `intent` written in
 * it, or null when it has no sure place for that. An `eq`/`keyframes` intent
 * edits the call at `liveAnchor` when given, and otherwise only a call that is
 * the sole one accepting its ops, never a guess between several.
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
        if (result.reason === 'no-change') {
            return playing;
        }
        return result.applied ? (nextSource ?? null) : null;
    };
    if (intent.kind !== 'eq' && intent.kind !== 'keyframes') {
        return commit(options);
    }
    const tree = readPatchTree(playing);
    const anchors = liveAnchor
        ? [playingAnchorOf(tree, intent.kind, liveAnchor)]
        : inlineCallsIn(tree, intent.kind).map(({ offset }) => offset);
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
    if (event.kind === 'tempo') {
        return event;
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
