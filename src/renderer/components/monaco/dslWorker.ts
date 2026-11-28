import type { Uri } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { DslTypeScriptWorkerApi } from './dslTsWorker';

/** The TypeScript worker serving `resource`, with the DSL's own requests. */
export async function dslWorker(monaco: Monaco, resource: Uri) {
    const worker = await (
        await monaco.typescript.getTypeScriptWorker()
    )(resource);
    return worker as typeof worker & DslTypeScriptWorkerApi;
}

/** The analyses the editor's own providers ask of a patch. */
export type DslAnalysis = Pick<
    DslTypeScriptWorkerApi,
    'getSignalSites' | 'getLocalRefactors' | 'getLocalRefactorEdits'
>;

let override: ((resource: Uri) => Promise<DslAnalysis>) | null = null;

/** Answers the analyses elsewhere than the worker; null restores it. */
export function setDslAnalysis(
    answer: ((resource: Uri) => Promise<DslAnalysis>) | null,
): void {
    override = answer;
}

/** Whoever answers the analyses for `resource`: the worker unless set. */
export function dslAnalysis(
    monaco: Monaco,
    resource: Uri,
): Promise<DslAnalysis> {
    return override ? override(resource) : dslWorker(monaco, resource);
}
