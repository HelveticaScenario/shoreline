import type { ModuleSchema } from '@modular/core';
import type { ResolvedPrettierOptions } from '../shared/dsl/prettierOptions';
import type { CheckerAccess } from './checker';
import type { DocRewriter } from './docRewriter';
import type { DocumentStore } from './documentStore';
import type { RunRecords, WorkspaceAssetEntry } from './protocol';
import type { SessionDirPaths } from './sessionDir';
import type { TscBridge } from './tscBridge';

/** What request handlers read. */
export interface ServerServices {
    docs: DocumentStore;
    checker: CheckerAccess;
    bridge: TscBridge;
    paths: SessionDirPaths;
    docRewriter: DocRewriter;
    getSettings(): ResolvedPrettierOptions;
    getSchemas(): readonly ModuleSchema[];
    getMidiInputs(): readonly string[];
    getAssets(): readonly WorkspaceAssetEntry[];
    getRunRecords(uri: string): RunRecords | null;
}

/** One request: what it reads, and the signal its cancellation aborts. */
export interface RequestContext {
    signal: AbortSignal;
    services: ServerServices;
}
