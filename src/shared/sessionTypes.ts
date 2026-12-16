import type {
    EqField,
    EqListTarget,
    KeyframesSourceOp,
    ScopeConfigPatch,
    TrackState,
} from '@shoreline/lang';
import type { QueuedTrigger } from '@modular/core';
import type { AssetKind } from './assetFiles';
import type { FileTreeEntry } from './ipcTypes';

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
    selection?: RemoteSelectionRange;
}

export interface SessionPeer {
    id: string;
    name: string;
    color: string;
    role: SessionRole;
    activeFile?: string;
    cursor?: RemoteCursorState;
}

/** Shared linear bar-clock timeline anchored in Host wall-clock ms. */
export interface SessionClockState {
    originHostMs: number;
    originBar: number;
    tempo: number;
    numerator: number;
    denominator: number;
    playing: boolean;
}

/** Workspace asset entry indexed by the Host for on-demand streaming. */
export interface AssetManifestEntry {
    /** Workspace-relative POSIX path without leading slash. */
    path: string;
    sha256: string;
    size: number;
    kind: AssetKind;
}

/** Synced Play / Update / Stop command broadcast by the Host. */
export type SessionPlaybackCommand =
    | {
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
    | {
          kind: 'stop';
          clock: SessionClockState;
          senderId: string;
          seq: number;
      };

export type MixerControlAction =
    | { type: 'state'; state: TrackState }
    | { type: 'gain'; value: number }
    | { type: 'pan'; value: number }
    | { type: 'send'; target: string; value: number }
    | { type: 'removeSend'; target: string };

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
          field: 'value' | 'position' | 'curve';
          lane?: number;
          part?: number;
          parts?: number;
          text: string;
      }
    | {
          kind: 'structural';
          op: KeyframesSourceOp;
      };

/**
 * Semantic control commit sent on mouse-up (or click for toggles).
 * Always serialized and resolved against the live AST on the Host so concurrent
 * control updates can never interleave into malformed code.
 */
export type SemanticControlIntent =
    | {
          kind: 'slider';
          bufferPath: string;
          group: string[];
          label: string;
          value: number;
      }
    | {
          kind: 'button';
          bufferPath: string;
          group: string[];
          label: string;
          pressed: boolean;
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
          action: MixerControlAction;
      }
    | {
          kind: 'eq';
          bufferPath: string;
          /** 0-based index of the `$eq(...)` call in source order. */
          callIndex: number;
          target: EqListTarget;
          ops: SerializedEqOp[];
      }
    | {
          kind: 'keyframes';
          bufferPath: string;
          /** 0-based index of the `$keyframes(...)` call in source order. */
          callIndex: number;
          ops: SerializedKeyframesOp[];
      }
    | {
          kind: 'scope';
          bufferPath: string;
          /** 0-based index of the `.scope(...)` call in source order. */
          scopeIndex: number;
          patch: ScopeConfigPatch;
      };

export interface ControlCommitResult {
    applied: boolean;
    reason?: 'missing' | 'stale' | 'syntax-guard' | 'no-change';
}

/** Minimal character delta emitted by Yjs when applying remote edits to Monaco. */
export interface TextDeltaOp {
    startOffset: number;
    deleteCount: number;
    insertText: string;
}

/** Remote text patch event pushed from main to renderer. */
export interface SessionTextDeltaEvent {
    /** Workspace-relative path. */
    filePath: string;
    ops: TextDeltaOp[];
    /** True when the entire content was initialized/replaced from host snapshot. */
    fullContent?: string;
}

/** Local Monaco edit sent from renderer to main's Yjs doc. */
export interface LocalTextChange {
    startOffset: number;
    deleteCount: number;
    insertText: string;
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
    clockOffsetMs: number;
    /** Local session workspace root (host's real folder, or guest's cache mirror). */
    workspaceRoot: string | null;
    /** Currently active synced file tree when in a session. */
    fileTree: FileTreeEntry[];
    /** Last error surfaced to the user, if any. */
    error?: string;
}

export interface HostSessionOptions {
    displayName: string;
    roomCode?: string;
}

export interface JoinSessionOptions {
    displayName: string;
    roomCode: string;
}
