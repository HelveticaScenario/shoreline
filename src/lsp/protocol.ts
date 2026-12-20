import type { ModuleSchema } from '@modular/core';
import type { Position, TextEdit } from 'vscode-languageserver-protocol';
import type { TranspileResult } from '@shoreline/lang';
import type { AssetKind } from '../shared/assetFiles';
import type { ModuleChannelsRecord } from '../shared/dsl/channels';
import type { DocsIndex } from '../shared/dsl/docsIndex';
import type { OutputResolutionRecord } from '../shared/dsl/outputResolutionRule';
import type { ResolvedPrettierOptions } from '../shared/dsl/prettierOptions';
import type { SongProblem } from '../shared/song/songTypes';
import type { TypeCheckerState } from '../shared/languageTooling';

/** What a run of one version of a patch chose, by the call it chose it for. */
export interface RunRecords {
    uri: string;
    /** The editor model's version the run compiled. */
    version: number;
    outputs: readonly OutputResolutionRecord[];
    mono: readonly ModuleChannelsRecord[];
}

export interface WorkspaceAssetEntry {
    /** Workspace-relative path (with leading `/` or `builtin/...`). */
    path: string;
    kind: AssetKind;
    voices?: string[];
}

/** A scene tag of a patch's history, as a song script's cues name it. */
export interface SongScene {
    name: string;
    /** The node it points at. */
    nodeId: string;
    ts: number;
    /** What the node changed: its facets, or a word for saves and roots. */
    summary: string[] | string;
}

/** A node of a patch's history, which a song script's cues can name by id. */
export interface SongNode {
    id: string;
    ts: number;
    /** The labels the node carries. */
    labels: string[];
    /** What the node changed: its facets, or a word for saves and roots. */
    summary: string[] | string;
}

/** What the cues of the song script at `songUri` can name, and what keeps them from playing. */
export interface SongContext {
    songUri: string;
    scenes: SongScene[];
    /** Every node of the patch's history, which a cue can name by id. */
    nodes: SongNode[];
    /** The named slots of the patch as it plays, else as saved. */
    slots: string[];
    /** The background check's problems while the song plays this patch. */
    problems: SongProblem[];
}

/** Transpiles TypeScript that Main lowered from the patch open at `uri`. */
export interface CompileForRuntimeRequest {
    type: 'compileForRuntime';
    requestId: string;
    uri?: string;
    /** The lowered code (`lowerSlotsForRuntime`), not the patch, or a song script. */
    source: string;
    /** A song script compiles to CommonJS; a patch, the default, as itself. */
    kind?: 'patch' | 'song';
}

export type MainToLspMessage =
    | {
          type: 'declarationsUpdated';
          libSource: string;
          docsIndex: DocsIndex;
          schemas: readonly ModuleSchema[];
      }
    | { type: 'midiInputsChanged'; inputs: string[] }
    | { type: 'assetsChanged'; assets: readonly WorkspaceAssetEntry[] }
    | { type: 'runResultsUpdated'; records: RunRecords }
    | { type: 'songContextUpdated'; context: SongContext }
    /** Replaces every setting. */
    | { type: 'settingsUpdated'; settings: ResolvedPrettierOptions }
    | { type: 'portHandoff'; clientId: string }
    | CompileForRuntimeRequest
    | { type: 'ping'; id: number }
    | { type: 'retryTypeChecker' }
    | { type: 'shutdown' };

export type LspToMainMessage =
    | { type: 'ready'; sessionDir: string }
    | { type: 'pong'; id: number }
    | {
          type: 'typeChecker';
          state: TypeCheckerState;
          pid: number | null;
          message?: string;
      }
    | {
          type: 'compileForRuntimeResult';
          requestId: string;
          result: TranspileResult;
      };

/** Params of `shoreline/formatStatement`. */
export interface FormatStatementParams {
    textDocument: { uri: string; version: number };
    position: Position;
}

/** Answer of `shoreline/formatStatement`, with edits to `version`. */
export interface FormatStatementResult {
    version: number;
    edits: TextEdit[];
}
