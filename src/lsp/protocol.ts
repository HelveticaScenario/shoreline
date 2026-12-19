import type { ModuleSchema } from '@modular/core';
import type { Position, TextEdit } from 'vscode-languageserver-protocol';
import type { CompileResult } from '@shoreline/lang';
import type { AssetKind } from '../shared/assetFiles';
import type { ModuleChannelsRecord } from '../shared/dsl/channels';
import type { DocsIndex } from '../shared/dsl/docsIndex';
import type { OutputResolutionRecord } from '../shared/dsl/outputResolutionRule';
import type { ResolvedPrettierOptions } from '../shared/dsl/prettierOptions';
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

export interface CompileForRuntimeRequest {
    type: 'compileForRuntime';
    requestId: string;
    uri?: string;
    source: string;
    /**
     * Transpile `source` directly as already-lowered TypeScript (for slot
     * sub-program runs). Its result carries only the code to run, and the
     * errors of a refusal are at offsets in `source`, for the caller to map
     * with its lowering (`loweredSpanToPatch`).
     */
    preLowered?: boolean;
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
          result: CompileResult;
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
