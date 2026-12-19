import type { ModuleSchema, SessionClockConfig } from '@modular/core';
import type { CodeStyle } from '@shoreline/lang';
import type { AuditionMark } from '../../shared/auditionTypes';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { HistoryReader } from '../history/historyAccess';
import type { SessionSongBridge } from '../song/songWiring';
import type {
    CommittedSlot,
    SlotMergePlan,
    SlotRegistry,
} from '../dsl/slotRegistry';
import type {
    AssetManifestEntry,
    SessionControlApplyEvent,
    SessionCursorEvent,
    SessionPathDeletedEvent,
    SessionPathRenamedEvent,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionYjsUpdateEvent,
} from '../../shared/sessionTypes';

export type PlaybackValidationResult =
    | ReadonlyMap<string, string>
    | {
          runtimeErrors: ReadonlyMap<string, string>;
          accessedAssets?: readonly string[];
          /** The merge the validation ran; the Host commits it as validated. */
          plan?: SlotMergePlan;
      };

/** The patch the engine plays and where its transport stands. */
export interface PlayingPatch {
    /** The stable id of the buffer the patch was run from. */
    sourceId: string | null;
    /** The source that plays, which may differ from the buffer's text. */
    source: string;
    snapshots: ReadonlyMap<string, CommittedSlot>;
    /**
     * The buffer's own slots, which a hosted session takes as its baseline,
     * when they are not `snapshots`: an audition plays or is queued.
     */
    baseline?: {
        snapshots: ReadonlyMap<string, CommittedSlot>;
        source: string;
    };
    /** The history node the patch auditions. */
    audition?: AuditionMark;
    tempo: number;
    numerator: number;
    denominator: number;
    /** The transport position in bars at wall time `atMs`. */
    bar: number;
    atMs: number;
}

export interface SessionHostBridge {
    cacheRoot: string;
    /** What a hosted session's song shares with the app's; none plays no songs. */
    song?: SessionSongBridge;
    getHostWorkspaceRoot: () => string | null;
    listWorkspaceTree: (root: string) => Promise<FileTreeEntry[]>;
    getCodeStyle: () => CodeStyle;
    /** Optional Rust module schemas for resolving positional parameter names in semantic facets. */
    getSchemas?: () => readonly ModuleSchema[];
    /**
     * Optional authoritative runtime + Rust graph validation of a candidate
     * playback merge before Host commits and broadcasts it. Returns a map of
     * `slotId -> errorMessage` (or `{ runtimeErrors, accessedAssets }`) for any
     * slots that failed runtime or graph validation, or throws if the whole
     * candidate is unrunnable.
     */
    validatePlaybackCandidate?: (
        bufferPath: string,
        source: string,
        committedRegistry: SlotRegistry,
        targetSlotIds?: ReadonlySet<string>,
    ) => Promise<PlaybackValidationResult>;
    /**
     * Optional guest-side asset pre-warm hook (e.g. decoding mirrored WAVs or
     * SVG drawings into the native cache before signaling barrier ready).
     */
    prewarmAsset?: (entry: AssetManifestEntry) => Promise<void> | void;
    /**
     * Phase 1 of 2-phase session playback commit: compile, execute, decode
     * referenced assets, construct Rust DSP modules and prepare resources
     * (`synth.preparePatchAsync`) ahead of the shared start/update bar so Phase 2
     * commits in sub-millisecond time across all peers.
     */
    prepareSessionPatch?: (
        bufferPath: string,
        source: string,
        signal: AbortSignal,
    ) => Promise<void>;
    /** The patch the engine plays, or null while it is stopped. */
    getPlayingPatch?: () => PlayingPatch | null;
    /** Drop any staged patch prepared by `prepareSessionPatch` without affecting live audio. */
    discardPreparedSessionPatch?: () => void;
    /** Read a workspace file for editor/Yjs display (stripping any version stamp). */
    readFileForEditor?: (absPath: string) => Promise<string>;
    /** Write a workspace file from editor/Yjs content (adding any version stamp). */
    writeFileFromEditor?: (absPath: string, content: string) => Promise<void>;
    /** Delete/trash a workspace path safely. */
    trashPath?: (absPath: string) => Promise<void>;
    onStateChange: (snapshot: SessionSnapshot) => void;
    /** Called only when workspace root or file tree actually changes. */
    onWorkspaceTreeChanged?: () => void;
    /** Opaque Yjs update emitted by remote peers or Host semantic control commits. */
    onYjsUpdate: (event: SessionYjsUpdateEvent) => void;
    /** High-frequency peer cursor update (kept off `SessionSnapshot` to avoid React re-renders). */
    onCursor?: (event: SessionCursorEvent) => void;
    /** Remote live control apply (sliders/toggle/mixer/inline panels on commit, `$btn` on press/release). */
    /** `senderId` is the peer who made the edit, given on the host only. */
    onControlApply?: (
        event: SessionControlApplyEvent,
        senderId?: string,
    ) => void;
    onPlaybackCommand: (command: SessionPlaybackCommand) => void;
    onClockConfig: (config: SessionClockConfig | null) => void;
    /** `senderId` is the peer who saved, given on the host only. */
    onFileSaved: (filePath: string, content: string, senderId?: string) => void;
    onPathRenamed?: (event: SessionPathRenamedEvent) => void;
    onPathDeleted?: (event: SessionPathDeletedEvent) => void;
    /** The host's patch histories, which guests read, by workspace-relative path. */
    history?: HistoryReader;
    /** On a guest: the host's history of the file at `filePath` gained records. */
    onHistoryChanged?: (filePath: string) => void;
}
