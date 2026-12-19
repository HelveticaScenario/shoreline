import {
    buildPatchDocumentTree,
    isIdentifier,
    parseShoreline,
    walkAst,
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

/** Find all `$eq`/`eq` or `$keyframes` call sites inside a document. */
function findInlineCalls(
    source: string,
    kind: 'eq' | 'keyframes',
): InlineCall[] {
    const calls: InlineCall[] = [];
    const parsed = parseShoreline(source, { cache: false, recover: true });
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
 * Map the live call anchor to the same call in the assembled committed
 * source: the call with the same ordinal among the inline calls of the slot
 * holding the anchor. Null when that slot has no committed match, or when
 * the live slot's inline calls differ from the committed slot's in number or
 * in the expressions they are called on, since an uncommitted edit then
 * leaves the ordinal pointing at another call.
 */
function committedAnchorFor(
    committedSources: ReadonlyMap<string, string>,
    committedCalls: readonly InlineCall[],
    kind: 'eq' | 'keyframes',
    live: LiveControlAnchor,
): number | null {
    const liveTree = buildPatchDocumentTree(
        parseShoreline(live.source, { cache: false, recover: true }),
    );
    const liveSlot = liveTree.slots.find(
        (s) => s.span.start <= live.offset && live.offset < s.span.end,
    );
    if (!liveSlot) {
        return null;
    }
    const liveInSlot = findInlineCalls(live.source, kind).filter(
        (c) => c.offset >= liveSlot.span.start && c.offset < liveSlot.span.end,
    );
    const ordinal =
        liveInSlot.filter((c) => c.offset <= live.offset).length - 1;
    if (ordinal < 0) {
        return null;
    }
    let base = 0;
    for (const [slotId, text] of committedSources) {
        if (slotId === liveSlot.id) {
            const inSlot = committedCalls.filter(
                (c) => c.offset >= base && c.offset < base + text.length,
            );
            const matches =
                inSlot.length === liveInSlot.length &&
                inSlot.every((c, i) => c.receiver === liveInSlot[i].receiver);
            return matches ? inSlot[ordinal].offset : null;
        }
        base += text.length + 1;
    }
    return null;
}

function findChangedSlot(
    committedSources: ReadonlyMap<string, string>,
    nextSource: string,
): { slotId: string; nextSourceText: string } | null {
    const nextTree = buildPatchDocumentTree(
        parseShoreline(nextSource, { cache: false, recover: true }),
    );
    for (const slot of nextTree.slots) {
        if (committedSources.get(slot.id) !== slot.sourceText) {
            return { nextSourceText: slot.sourceText, slotId: slot.id };
        }
    }
    return null;
}

/**
 * Apply a live-applied `SemanticControlIntent` to the assembled committed
 * slots in `committedSources` (so cross-slot `$cGroup` and `$bus` declarations
 * resolve accurately), preserving any unrelated manual edits in the live buffer
 * as dirty while keeping the already-live control clean. An `eq`/`keyframes`
 * intent edits the call at `liveAnchor` when given, and otherwise only a call
 * that is the sole one accepting its ops, never a guess between several.
 */
export function applyLiveControlIntentToSlotSources(
    committedSources: ReadonlyMap<string, string>,
    intent: SemanticControlIntent,
    options: Pick<ControlCommitOptions, 'style' | 'fromTrackOverride'> & {
        liveAnchor?: LiveControlAnchor;
    } = {},
): { slotId: string; nextSourceText: string } | null {
    if (!isLiveAppliedControlIntent(intent) || committedSources.size === 0) {
        return null;
    }
    const assembled = [...committedSources.values()].join('\n');
    if (intent.kind === 'eq' || intent.kind === 'keyframes') {
        const needle = intent.kind === 'eq' ? 'eq(' : '$keyframes(';
        if (!assembled.includes(needle)) {
            return null;
        }
        const { liveAnchor, ...commitOptions } = options;
        const calls = findInlineCalls(assembled, intent.kind);
        let candidates: readonly number[] = calls.map((c) => c.offset);
        if (liveAnchor) {
            const mapped = committedAnchorFor(
                committedSources,
                calls,
                intent.kind,
                liveAnchor,
            );
            candidates = mapped === null ? [] : [mapped];
        }
        let applied: string | null = null;
        for (const anchor of candidates) {
            const computed = computeSemanticControlCommit(assembled, intent, {
                ...commitOptions,
                resolvedAnchor: anchor,
            });
            if (
                computed.result.applied &&
                computed.nextSource !== undefined &&
                computed.nextSource !== assembled
            ) {
                if (applied !== null) {
                    return null;
                }
                applied = computed.nextSource;
            }
        }
        return applied === null
            ? null
            : findChangedSlot(committedSources, applied);
    }
    const computed = computeSemanticControlCommit(assembled, intent, options);
    if (
        computed.result.applied &&
        computed.nextSource !== undefined &&
        computed.nextSource !== assembled
    ) {
        return findChangedSlot(committedSources, computed.nextSource);
    }
    return null;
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
 * `SemanticControlIntent` for live code preview or committed-slot sync.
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
