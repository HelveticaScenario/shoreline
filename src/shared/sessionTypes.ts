import type {
    EqField,
    EqLaneOp,
    EqListTarget,
    KeyframesSourceOp,
    ScopeConfigPatch,
} from '@shoreline/lang';
import type { QueuedTrigger, VideoBlend } from '@modular/core';
import type { AssetKind } from './assetFiles';
import type { FileTreeEntry } from './ipcTypes';
import type { SessionAssetSyncState } from './sessionAssetSyncTypes';
import type {
    SessionControlLocks,
    SessionSlotClaims,
} from './sessionClaimTypes';
import type { VideoLevel } from './video/videoMix';

export type {
    SessionAssetSyncState,
    SessionPeerAssetProgress,
} from './sessionAssetSyncTypes';
export type {
    BufferControlLocks,
    BufferSlotClaims,
    SessionControlLock,
    SessionControlLocks,
    SessionSlotClaims,
    SlotClaimRecord,
} from './sessionClaimTypes';

export type SessionRole = 'host' | 'guest';

export type SessionStatus = 'disconnected' | 'connecting' | 'connected';

export interface RemoteSelectionRange {
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
}

export interface RemoteCursorState {
    /** Workspace-relative path (POSIX slashes, no leading slash). */
    filePath: string;
    lineNumber: number;
    column: number;
    /** Encoded Yjs RelativePosition for the caret so edits above never snap cursors back. */
    relPos?: number[];
    selection?: RemoteSelectionRange;
    selectionStartRelPos?: number[];
    selectionEndRelPos?: number[];
}

/**
 * What made an edit: typing, a control that wrote its value in the text, undoing
 * what was typed, formatting the code, or redoing what was undone. A message has
 * the index of one.
 */
export const EDIT_KINDS = [
    'typing',
    'control',
    'undo',
    'format',
    'redo',
] as const;

export type EditKind = (typeof EDIT_KINDS)[number];

export interface SessionPeer {
    id: string;
    name: string;
    color: string;
    role: SessionRole;
    /** Workspace-relative path the peer is currently focused on (low-frequency). */
    activeFile?: string;
}

/** High-frequency cursor presence update kept separate from `SessionSnapshot`. */
export interface SessionCursorEvent {
    peerId: string;
    cursor: RemoteCursorState | null;
}

/** Shared piecewise-linear bar-clock timeline anchored in Host wall-clock ms. */
export interface SessionClockState {
    originHostMs: number;
    originBar: number;
    tempo: number;
    numerator: number;
    denominator: number;
    playing: boolean;
    /** Optional deferred tempo/time-signature transition taking effect at `nextOriginBar`. */
    nextOriginBar?: number;
    nextTempo?: number;
    nextNumerator?: number;
    nextDenominator?: number;
    /** When true, crossing `nextOriginBar` also resets bar phase/index to 0 (patch switch). */
    nextResetBar?: boolean;
    /** Changes each time the host restarts the transport, and only then. */
    restartEpoch?: number;
}

/** Workspace asset entry indexed by the Host for on-demand streaming. */
export interface AssetManifestEntry {
    /** Workspace-relative POSIX path without leading slash. */
    path: string;
    sha256: string;
    size: number;
    kind: AssetKind;
}

/** Synced Play / Update / Stop / Cancel command broadcast by the Host. */
export interface SessionRunCommand {
    kind: 'run';
    /** Workspace-relative path of the patch buffer to execute. */
    bufferPath: string;
    /** Exact source snapshot to compile so every peer runs identical code. */
    source: string;
    trigger: QueuedTrigger;
    atBar?: number;
    clock: SessionClockState;
    senderId: string;
    seq: number;
}

export type SessionPlaybackCommand =
    | SessionRunCommand
    | {
          kind: 'stop';
          clock: SessionClockState;
          senderId: string;
          seq: number;
      }
    | {
          /** Drops the update that waits for its bar or beat. */
          kind: 'cancel';
          /**
           * What plays instead, for a peer that has only the cancelled update.
           * Null for the host, whose engine always has it.
           */
          run: SessionRunCommand | null;
          clock: SessionClockState;
          senderId: string;
          seq: number;
      };

/** Something the host tells one peer, to show in passing. */
export type SessionNotice = { kind: 'closeDeclined'; path: string };

/** A tab with unsaved edits that guests asked the host to close. */
export interface SessionCloseRequest {
    path: string;
    /** The names of the guests who asked. */
    names: string[];
}

/**
 * What a run request settles to: the command every peer applies, or
 * `cancelled` when a newer run, a stop or a cancelled asset sync superseded
 * it. A cancelled run is not a failure; a failure rejects. `needs` is an update
 * that makes no sense without edits others have not played.
 */
export type SessionPlaybackRunResult =
    | SessionPlaybackCommand
    | { kind: 'cancelled' }
    | {
          kind: 'needs';
          edits: SessionNeededEdit[];
          /** Whether the code to bring in is still being written. */
          isUnfinished: boolean;
      };

/** Someone else's edit, by the statement it is in. */
export interface SessionNeededEdit {
    peerId: string;
    statement: string;
}

export type MixerControlAction =
    | { type: 'state'; prop: 'mute' | 'solo'; value: boolean }
    | { type: 'gain'; value: number | null; fromTrack?: boolean }
    | { type: 'pan'; value: number | null; fromTrack?: boolean }
    | { type: 'send'; target: string; value: number; fromTrack?: boolean }
    | { type: 'removeSend'; target: string; fromTrack?: boolean }
    /** `null` is the level left out of the code. On Main, `opacity` alone, and
     *  always a number. */
    | {
          type: 'video';
          level: VideoLevel;
          value: number | null;
          fromTrack?: boolean;
      }
    /** `null` is the blend left out of the code: `'normal'`. */
    | { type: 'blend'; value: VideoBlend | null; fromTrack?: boolean };

export interface SerializedFieldValue {
    /** Raw literal text (e.g. `'1200'`, `'0.7'`) or unquoted string content when `quoted` is true. */
    text: string;
    quoted?: boolean;
}

export type SerializedEqOp =
    | {
          kind: 'set';
          index: number;
          field: EqField;
          value: SerializedFieldValue;
      }
    | {
          kind: 'add';
          fields: Partial<Record<EqField, SerializedFieldValue>>;
      }
    | { kind: 'remove'; index: number };

export type SerializedKeyframesOp =
    | {
          kind: 'setLiteral';
          index: number;
          field: 'value' | 'position';
          lane?: number;
          text: string;
      }
    | {
          kind: 'structural';
          op: KeyframesSourceOp;
      };

/** The tempos a session's clock runs at, in BPM. */
export const MIN_TEMPO = 1;
export const MAX_TEMPO = 999;

/** The tempo of a buffer's patch, set in its `$setTempo(...)`. */
export interface TempoControl {
    kind: 'tempo';
    bufferPath: string;
    /** BPM, from `MIN_TEMPO` to `MAX_TEMPO`. */
    value: number;
}

/**
 * Semantic control commit sent on mouse-up (or click for toggles).
 * Always serialized and resolved against the live AST on the Host so concurrent
 * control updates can never interleave into malformed code.
 */
export type SemanticControlIntent =
    | TempoControl
    | {
          kind: 'slider';
          bufferPath: string;
          group: string[];
          label: string;
          value: number;
          /** True for code-only edits that do not change live audio. */
          codeOnly?: boolean;
      }
    | {
          kind: 'button';
          bufferPath: string;
          group: string[];
          label: string;
          pressed: boolean;
          /** True for code-only edits that do not change live audio. */
          codeOnly?: boolean;
      }
    | {
          kind: 'groupCollapse';
          bufferPath: string;
          group: string[];
          label: string;
          collapsed: boolean;
      }
    | {
          kind: 'mixer';
          bufferPath: string;
          trackKey: string;
          main?: boolean;
          /** True for code-only (Ctrl/Cmd) edits that do not change live audio. */
          codeOnly?: boolean;
          action: MixerControlAction;
      }
    | {
          kind: 'eq';
          bufferPath: string;
          /** Encoded Yjs RelativePosition at the `$eq(...)` / `.eq(...)` call anchor. */
          anchorRelPos?: number[];
          /** Fallback offset when no Yjs doc is active (e.g. direct unit tests). */
          anchorOffset?: number;
          target: EqListTarget;
          ops: SerializedEqOp[];
          laneOp?: { listCount: number; op: EqLaneOp };
      }
    | {
          kind: 'keyframes';
          bufferPath: string;
          /** Encoded Yjs RelativePosition at the `$keyframes(...)` call anchor. */
          anchorRelPos?: number[];
          /** Fallback offset when no Yjs doc is active (e.g. direct unit tests). */
          anchorOffset?: number;
          /** Number of keyframes the client expected before this commit. */
          expectedCount: number;
          ops: SerializedKeyframesOp[];
      }
    | {
          kind: 'scope';
          bufferPath: string;
          /** Encoded Yjs RelativePosition at the `.scope(...)` call anchor. */
          anchorRelPos?: number[];
          /** Fallback offset when no Yjs doc is active (e.g. direct unit tests). */
          anchorOffset?: number;
          patch: ScopeConfigPatch;
      };

export interface ControlCommitResult {
    applied: boolean;
    reason?:
        | 'missing'
        | 'stale'
        | 'syntax-guard'
        | 'no-change'
        | 'invalid'
        | 'locked'
        /** The host did not answer. */
        | 'unreachable';
}

/**
 * Live audio + UI control update broadcast to remote peers during drags
 * (`live: true`, throttled best-effort) and on commit (`live: false`/omitted,
 * reliable), or on press/release for momentary `$btn` gates.
 */
export type SessionControlApplyEvent =
    | TempoControl
    | {
          kind: 'slider';
          bufferPath: string;
          group: string[];
          label: string;
          value: number;
          /** True for throttled mid-drag streaming updates; false/omitted on final commit. */
          live?: boolean;
      }
    | {
          kind: 'button';
          bufferPath: string;
          group: string[];
          label: string;
          mode: 'toggle' | 'gate';
          pressed: boolean;
      }
    | {
          kind: 'mixer';
          bufferPath: string;
          trackKey: string;
          main?: boolean;
          action: MixerControlAction;
          /** True for throttled mid-drag streaming updates; false/omitted on final commit. */
          live?: boolean;
      }
    | {
          kind: 'inlinePanel';
          bufferPath: string;
          panelKind: 'eq' | 'keyframes';
          panelIndex: number;
          params: Record<string, unknown>;
          /** True for throttled mid-drag streaming updates; false/omitted on final commit. */
          live?: boolean;
          /** Optional semantic intent used to live-preview code on remote peers without touching undo. */
          previewIntent?: Extract<
              SemanticControlIntent,
              { kind: 'eq' | 'keyframes' }
          >;
      };

/** Opaque Yjs CRDT update exchanged between Renderer and Main over IPC. */
export interface SessionYjsUpdateEvent {
    /** Workspace-relative path. */
    filePath: string;
    update: Uint8Array;
}

/** Broadcast when the Host renames a file or folder so peers update open tabs. */
export interface SessionPathRenamedEvent {
    oldPath: string;
    newPath: string;
}

/** Broadcast when the Host deletes a file or folder so peers close stale tabs. */
export interface SessionPathDeletedEvent {
    path: string;
}

/** Initial dirty buffer snapshot seeded into the Host before opening the swarm. */
export interface InitialHostBuffer {
    path: string;
    content: string;
    savedContent: string;
    /** Optional pre-existing solo `Y.Doc` state update so hosting preserves CRDT identity and undo history. */
    yjsState?: Uint8Array;
}

export interface PendingJoinRequest {
    id: string;
    name: string;
    requestedAt: number;
}

/** Complete session state snapshot pushed from main to renderer. */
export interface SessionSnapshot {
    status: SessionStatus;
    role: SessionRole | null;
    roomCode: string | null;
    selfId: string | null;
    selfName: string;
    hostName: string | null;
    peers: SessionPeer[];
    /** Guests currently waiting for the Host to let them into the session. */
    pendingJoinRequests?: PendingJoinRequest[];
    /** On the Host, tabs with unsaved edits that guests asked it to close. */
    closeRequests?: SessionCloseRequest[];
    /** True on a Guest while connected to the Host and waiting to be admitted. */
    awaitingApproval?: boolean;
    /** True on a Guest that lost the connection to the Host and is on its way back. */
    reconnecting?: boolean;
    clockOffsetMs: number;
    /** Local session workspace root (host's real folder, or guest's cache mirror). */
    workspaceRoot: string | null;
    /** Currently active synced file tree when in a session. */
    fileTree: FileTreeEntry[];
    /** Shared open editor buffer paths (workspace-relative files and `untitled:<n>`) synced across all peers. */
    openEditors?: string[];
    /** Monotonic Host revision for `openEditors` so RPC replies and control broadcasts never race. */
    openEditorsRev?: number;
    /** Host's currently active editor buffer path (used to focus the same tab when joining). */
    hostActiveEditor?: string | null;
    /** Live per-buffer slot ownership claims across connected peers. */
    claims?: SessionSlotClaims;
    /** Active per-buffer control locks held while a peer drags a slider or mixer control. */
    controlLocks?: SessionControlLocks;
    /** Active pre-start asset sync progress while delaying playback from stopped. */
    assetSync?: SessionAssetSyncState | null;
    /** Last error surfaced to the user, if any. */
    error?: string;
}

export interface HostSessionOptions {
    displayName: string;
    roomCode?: string;
    initialBuffers?: InitialHostBuffer[];
    /** Ordered list of open editor session paths (workspace files & `untitled:<n>`) when hosting starts. */
    initialOpenEditors?: string[];
    /** Host's active editor session path when hosting starts. */
    initialActiveEditor?: string | null;
    /**
     * The buffer whose patch the host plays when hosting starts: its session
     * path and the stable buffer id its run was sent with.
     */
    initialPlaying?: { path: string; sourceId: string | null } | null;
    /** The highest `untitled:<n>` number any of the host's buffers was opened under. */
    lastUntitled?: number;
}

export interface JoinSessionOptions {
    displayName: string;
    roomCode: string;
}
