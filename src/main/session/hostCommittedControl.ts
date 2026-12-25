import type { CodeStyle } from '@shoreline/lang';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import {
    applyLiveControlIntentToSlotSources,
    type LiveControlAnchor,
} from '../../shared/liveControlSlotSync';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { SlotRegistry } from '../dsl/slotRegistry';
import { parseTree } from './hostSlotTree';

export interface LiveControlCommitOptions {
    style?: CodeStyle;
    fromTrackOverride?: boolean;
    liveAnchor?: LiveControlAnchor;
}

/** A control edit made in buffer `path`. */
export interface ControlEdit {
    readonly path: string;
    readonly intent: SemanticControlIntent;
    readonly options: LiveControlCommitOptions;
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

/** `source` with the text `from` of its slot `id` replaced, or null when the slot is not there. */
function replaceSlotText(
    source: string,
    id: string,
    from: string,
    to: string,
): string | null {
    const start = parseTree(source).byId.get(id)?.span.start;
    return start !== undefined && source.startsWith(from, start)
        ? source.slice(0, start) + to + source.slice(start + from.length)
        : null;
}

/** A slot a control edit changed. */
interface CommittedControl {
    slotId: string;
    /** Null for a setting the edit added. */
    previousText: string | null;
    nextText: string;
}

/**
 * Commits a control intent into `reg`'s snapshots. A `setting:` slot the
 * baseline lacks is added. Returns `null` when the intent changes nothing.
 */
export function commitControlToRegistry(
    reg: SlotRegistry,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): CommittedControl | null {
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
        slotId: updated.slotId,
    };
}

/**
 * The last run's source with a committed control edit applied, or `null`
 * when it does not hold the slot that changed.
 */
export function patchRunSource(
    source: string,
    { nextText, previousText, slotId }: CommittedControl,
    intent: SemanticControlIntent,
    options: LiveControlCommitOptions,
): string | null {
    return previousText !== null
        ? replaceSlotText(source, slotId, previousText, nextText)
        : settingCommitSource(source, intent, options);
}

/**
 * Commits a control edit into `reg`, and returns `source`, which holds the
 * same slots, with the edit in it. Null when the edit changes nothing.
 */
export function commitControl(
    reg: SlotRegistry,
    source: string,
    { intent, options }: ControlEdit,
): string | null {
    const committed = commitControlToRegistry(reg, intent, options);
    return (
        committed &&
        (patchRunSource(source, committed, intent, options) ?? source)
    );
}

/** Commits `edits` into `reg` in order, and returns `source` with them. */
export function commitControls(
    reg: SlotRegistry,
    source: string,
    edits: readonly ControlEdit[],
): string {
    return edits.reduce(
        (text, edit) => commitControl(reg, text, edit) ?? text,
        source,
    );
}
