import type { ModuleSchema, SessionClockConfig } from '@modular/core';
import type { CodeStyle } from '@shoreline/lang';
import type { FileTreeEntry } from '../../shared/ipcTypes';
import type { HistoryMarker } from '../history/historyAccess';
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
    SessionPlaybackRunResult,
    SessionPlaybackCommand,
    SessionSnapshot,
    SessionYjsUpdateEvent,
} from '../../shared/sessionTypes';

/** The tempo and time signature a patch sets. */
export interface PatchTransport {
    tempo: number;
    numerator: number;
    denominator: number;
}

export interface PlaybackValidationResult {
    accessedAssets?: readonly string[];
    /** The merge the validation ran; the Host commits it as validated. */
    plan?: SlotMergePlan;
    /** What the patch set when it ran, which the session clock follows. */
    transport?: PatchTransport;
}

/** The patch the engine plays and where its transport stands. */
export interface PlayingPatch {
    /** The stable id of the buffer the patch was run from. */
    sourceId: string | null;
    /** The source that plays, which may differ from the buffer's text. */
    source: string;
    snapshots: ReadonlyMap<string, CommittedSlot>;
    tempo: number;
    numerator: number;
    denominator: number;
    /** The transport position in bars at wall time `atMs`. */
    bar: number;
    atMs: number;
}

export interface SessionHostBridge {
    cacheRoot: string;
    /**
     * A secret this install keeps across launches, from which a guest derives
     * the key that restores its peer id.
     */
    getInstallIdentity: () => string;
    getHostWorkspaceRoot: () => string | null;
    listWorkspaceTree: (root: string) => Promise<FileTreeEntry[]>;
    getCodeStyle: () => CodeStyle;
    /** Optional Rust module schemas for resolving positional parameter names in semantic facets. */
    getSchemas?: () => readonly ModuleSchema[];
    /**
     * Optional authoritative runtime + Rust graph validation of a candidate
     * playback merge before Host commits and broadcasts it: the merge and
     * the workspace assets it reads. Throws when the candidate fails anywhere,
     * naming lines of `editorSource`, the buffer it came from.
     */
    validatePlaybackCandidate?: (
        bufferPath: string,
        source: string,
        committedRegistry: SlotRegistry,
        targetSlotIds?: ReadonlySet<string>,
        editorSource?: string,
    ) => Promise<PlaybackValidationResult>;
    /**
     * Phase 1 of 2-phase session playback commit: compile, execute, decode
     * referenced assets, construct Rust DSP modules and prepare resources
     * (`synth.preparePatchAsync`) ahead of the shared start/update bar so Phase 2
     * commits in sub-millisecond time across all peers. `assets` are the
     * workspace files the run is known to read.
     */
    prepareSessionPatch: (
        bufferPath: string,
        source: string,
        assets: readonly AssetManifestEntry[],
        signal: AbortSignal,
    ) => Promise<void>;
    /** The patch the engine plays, or null while it is stopped. */
    getPlayingPatch?: () => PlayingPatch | null;
    /** Drop any staged patch prepared by `prepareSessionPatch` without affecting live audio. */
    discardPreparedSessionPatch: () => void;
    /** Read a workspace file for editor/Yjs display (stripping any version stamp). */
    readFileForEditor?: (absPath: string) => Promise<string>;
    /**
     * Write a workspace file from editor/Yjs content (adding any version
     * stamp). A `fresh` one is first saved from an untitled buffer.
     */
    writeFileFromEditor?: (
        absPath: string,
        content: string,
        fresh: boolean,
    ) => Promise<void>;
    /** Delete/trash a workspace path safely. */
    trashPath?: (absPath: string) => Promise<void>;
    onStateChange: (snapshot: SessionSnapshot) => void;
    /** Called only when workspace root or file tree actually changes. */
    onWorkspaceTreeChanged?: () => void;
    /** Opaque Yjs update emitted by remote peers or Host semantic control commits. */
    onYjsUpdate: (event: SessionYjsUpdateEvent) => void;
    /** High-frequency peer cursor update (kept off `SessionSnapshot` to avoid React re-renders). */
    onCursor?: (event: SessionCursorEvent) => void;
    /**
     * Remote live control apply (sliders/toggle/mixer/inline panels on commit, `$btn` on press/release).
     * `senderId` is the peer who made the edit, given on the host only.
     */
    onControlApply?: (
        event: SessionControlApplyEvent,
        senderId?: string,
    ) => void;
    onPlaybackCommand: (command: SessionPlaybackCommand) => void;
    onClockConfig: (config: SessionClockConfig | null) => void;
    onFileSaved: (filePath: string, content: string) => void;
    onPathRenamed?: (event: SessionPathRenamedEvent) => void;
    /** Hears on the host of a run of `filePath` as it starts to be prepared. */
    onRunStarting?: (
        filePath: string,
        run: Promise<SessionPlaybackRunResult>,
    ) => void;
    onPathDeleted?: (event: SessionPathDeletedEvent) => void;
    /** The host's patch histories, which guests read and mark, by workspace-relative path. */
    history?: HistoryMarker;
    /** On a guest: the host's history of the file at `filePath` gained records. */
    onHistoryChanged?: (filePath: string) => void;
}
