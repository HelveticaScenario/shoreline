import type { AuditionMark, RunPlay } from '../../shared/auditionTypes';
import type { SongMark } from '../../shared/song/songTypes';
import type { SlotMergePlan } from '../dsl/slotRegistry';
import type { HostFileStore } from './hostFileStore';
import type { HostPlaybackController } from './hostPlayback';
import type { SessionHostBridge } from './sessionTypesInternal';
import type { WorkspaceDocStore } from './workspaceDoc';

export interface RunSourceDeps {
    bridge: Pick<SessionHostBridge, 'history'>;
    docs: Pick<WorkspaceDocStore, 'getContent'>;
    files: Pick<HostFileStore, 'loadFile'>;
    playback: Pick<HostPlaybackController, 'returnSource'>;
}

/**
 * A cue of the host's song, or the run that hands its slots back: `source`
 * changes only `slotIds`, the song's attached slots, and lands no earlier
 * than `atBar`. Only the host's song plays one; no peer can request it.
 */
export interface SongCuePlay {
    kind: 'cue';
    source: string;
    slotIds: readonly string[];
    atBar?: number;
    mark: SongMark;
}

/** What a run on the host plays in place of its buffer's text. */
export type HostRunPlay = RunPlay | SongCuePlay;

/**
 * What a run plays. A `fixed` source is not the buffer's text (a history
 * node, or the buffer's committed baseline), so claims never scope it and
 * edits to the buffer never change it.
 */
export interface RunSource {
    source: string;
    fixed: boolean;
    /** Set when the run auditions a history node. */
    audition?: AuditionMark;
    /** Set for a song's run, which changes only its slots. */
    cue?: SongCuePlay;
}

/**
 * The source of a run of buffer `normalized`: a song cue's, `play`'s
 * history node, the buffer's committed baseline when `play` returns to it
 * (the buffer's text while it has none), else the buffer's text.
 */
export async function resolveRunSource(
    deps: RunSourceDeps,
    normalized: string,
    play: HostRunPlay | undefined,
): Promise<RunSource> {
    if (play?.kind === 'cue') {
        return { cue: play, fixed: true, source: play.source };
    }
    if (play?.kind === 'node') {
        const source =
            (await deps.bridge.history?.source(normalized, play.nodeId)) ??
            null;
        if (source === null) {
            throw new Error(
                `The history of ${normalized} has no version ${play.nodeId}`,
            );
        }
        const { label, nodeId } = play;
        return { audition: { label, nodeId }, fixed: true, source };
    }
    if (play?.kind === 'return') {
        const source = deps.playback.returnSource(normalized);
        if (source !== null) {
            return { fixed: true, source };
        }
    }
    const content = deps.docs.getContent(normalized);
    if (content !== null) {
        return { fixed: false, source: content };
    }
    const loaded = await deps.files.loadFile(normalized);
    return {
        fixed: false,
        source: deps.docs.getContent(normalized) ?? loaded.content,
    };
}

/**
 * Why an audition is refused when some of its node's slots do not run: it
 * plays the node whole, never part of it over the buffer.
 */
export function auditionRefusal(
    plan: Pick<SlotMergePlan, 'slotStatuses'>,
): string {
    const failing = plan.slotStatuses
        .filter(({ status }) => status !== 'synced')
        .map(({ id, message, name }) =>
            message ? `${name ?? id}: ${message}` : (name ?? id),
        );
    return `Some of its slots no longer run: ${failing.join('; ')}`;
}
