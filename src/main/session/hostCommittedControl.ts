import type { CodeStyle } from '@shoreline/lang';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import {
    applyLiveControlIntentToSlotSources,
    type LiveControlAnchor,
} from '../../shared/liveControlSlotSync';
import type {
    SemanticControlIntent,
    SessionPlaybackCommand,
} from '../../shared/sessionTypes';
import type { SlotRegistry } from '../dsl/slotRegistry';

export interface LiveControlCommitOptions {
    style?: CodeStyle;
    fromTrackOverride?: boolean;
    liveAnchor?: LiveControlAnchor;
}

/** `source` with a global-setting intent applied, or null when it does not apply. */
function settingCommitSource(
    source: string,
    intent: SemanticControlIntent,
    options: { style?: CodeStyle; fromTrackOverride?: boolean },
): string | null {
    const patched = computeSemanticControlCommit(source, intent, {
        fromTrackOverride: options.fromTrackOverride,
        style: options.style,
    });
    return patched.result.applied && patched.nextSource !== undefined
        ? patched.nextSource
        : null;
}

/** `source` with its only occurrence of `from` replaced, or null when `from` is absent or repeated. */
function replaceUniqueSlice(
    source: string,
    from: string,
    to: string,
): string | null {
    const at = source.indexOf(from);
    if (at === -1 || source.indexOf(from, at + 1) !== -1) {
        return null;
    }
    return source.slice(0, at) + to + source.slice(at + from.length);
}

/**
 * Commits a control intent into `reg`'s snapshots. A `setting:` slot the
 * baseline lacks is added. Returns `null` when the intent changes nothing,
 * otherwise the slot's previous committed text (`null` for an added setting)
 * and its new text.
 */
export function commitControlToRegistry(
    reg: SlotRegistry,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): { previousText: string | null; nextText: string } | null {
    const slotSources = new Map<string, string>();
    for (const [id, snap] of reg.snapshots) {
        slotSources.set(id, snap.sourceText);
    }
    const updated = applyLiveControlIntentToSlotSources(
        slotSources,
        intent,
        options,
    );
    if (!updated) {
        return null;
    }
    const existing = reg.snapshots.get(updated.slotId);
    const nextCommitted = new Map(reg.snapshots);
    if (existing) {
        nextCommitted.set(updated.slotId, {
            ...existing,
            sourceText: updated.nextSourceText,
        });
    } else if (updated.slotId.startsWith('setting:')) {
        nextCommitted.set(updated.slotId, {
            hardDeps: [],
            id: updated.slotId,
            kind: 'globalSetting',
            name: updated.slotId.slice('setting:'.length),
            order: nextCommitted.size,
            sourceText: updated.nextSourceText,
        });
    } else {
        return null;
    }
    reg.commit(nextCommitted);
    return {
        nextText: updated.nextSourceText,
        previousText: existing ? existing.sourceText : null,
    };
}

/**
 * The last run's source with a committed control edit applied, or `null`
 * when it cannot be located unambiguously.
 */
export function patchRunSource(
    source: string,
    committed: { previousText: string | null; nextText: string },
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): string | null {
    return committed.previousText !== null
        ? replaceUniqueSlice(source, committed.previousText, committed.nextText)
        : settingCommitSource(source, intent, options);
}

/** `playback` of buffer `path` with a committed control edit in its source. */
export function withControl(
    playback: SessionPlaybackCommand | null,
    path: string,
    committed: { previousText: string | null; nextText: string },
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): SessionPlaybackCommand | null {
    if (playback?.kind !== 'run' || playback.bufferPath !== path) {
        return playback;
    }
    const source = patchRunSource(playback.source, committed, intent, options);
    return source === null ? playback : { ...playback, source };
}
