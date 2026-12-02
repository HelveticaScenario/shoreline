import type { ModuleSchema } from '@modular/core';
import type { SpanMapSegment } from 'typescript-7/ast';
import type {
    CallSiteLiteralRecord,
    ShorelineDiagnostic,
    TrackCallSpan,
} from '@shoreline/lang';
import type { QuoteStyle } from '@shoreline/prettier-plugin';
import type { DocsIndex } from '../shared/dsl/docsIndex';

export interface ShorelineLspSettings {
    printWidth?: number;
    tabWidth?: number;
    semi?: boolean;
    trailingComma?: 'all' | 'es5' | 'none';
    shorelineQuoteStyle?: QuoteStyle;
    shorelineWetSameLine?: boolean;
    [key: string]: unknown;
}

export interface RunOutputHintRecord {
    /** 1-based line in Stage 0 `.sl`. */
    line: number;
    /** 1-based column in Stage 0 `.sl`. */
    column: number;
    /** 0-based UTF-16 offset in Stage 0 `.sl` (optional; computed from line/col if absent). */
    offset?: number;
    /** Hint label, e.g. `._cv` or `.mono()`. */
    label: string;
    kind: 'output' | 'mono';
}

export interface WorkspaceAssetEntry {
    /** Workspace-relative path (with leading `/` or `builtin/...`). */
    path: string;
    kind: 'wav' | 'syx' | 'media' | 'other';
    voices?: string[];
}

export interface CompileForRuntimeRequest {
    type: 'compileForRuntime';
    requestId: string;
    uri?: string;
    version?: number;
    source: string;
}

export interface CompileForRuntimeResponse {
    type: 'compileForRuntimeResult';
    requestId: string;
    jsCode: string;
    loweredCode: string;
    segments: readonly SpanMapSegment[];
    trackCallSpans: TrackCallSpan[];
    sourceMapText?: string;
    callSiteLiterals: CallSiteLiteralRecord[];
    diagnostics: ShorelineDiagnostic[];
    error?: string;
}

export type MainToLspMessage =
    | {
          type: 'declarationsUpdated';
          libSource: string;
          docsIndex: DocsIndex;
          schemas: readonly ModuleSchema[];
      }
    | {
          type: 'midiDevicesChanged';
          devices: readonly string[];
      }
    | {
          type: 'assetsChanged';
          assets: readonly WorkspaceAssetEntry[];
      }
    | {
          type: 'runResultsUpdated';
          uri: string;
          version?: number;
          records: readonly RunOutputHintRecord[];
      }
    | {
          type: 'settingsUpdated';
          settings: ShorelineLspSettings;
      }
    | {
          type: 'portHandoff';
          clientId: string;
      }
    | CompileForRuntimeRequest
    | {
          type: 'shutdown';
      };

export type LspStatusState =
    'starting' | 'ready' | 'restarting' | 'paused' | 'error';

export type LspToMainMessage =
    | {
          type: 'ready';
          sessionDir: string;
      }
    | {
          type: 'status';
          state: LspStatusState;
          message?: string;
      }
    | CompileForRuntimeResponse;
