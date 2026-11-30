import type {
    LocalRefactor,
    LocalRefactorEdits,
    RefactorStyle,
} from '../../../shared/dsl/localRefactors';
import type {
    SignalSite,
    SignalSiteTables,
} from '../../../shared/dsl/signalSites';

/** The analyses the editor's own providers ask of a patch model. */
export interface DslAnalysis {
    getSignalSites(
        fileName: string,
        tables: SignalSiteTables,
    ): Promise<SignalSite[]>;
    getLocalRefactors(
        fileName: string,
        start: number,
        end: number,
        invoked: boolean,
    ): Promise<LocalRefactor[]>;
    getLocalRefactorEdits(
        fileName: string,
        start: number,
        end: number,
        refactor: string,
        action: string,
        style: RefactorStyle,
    ): Promise<LocalRefactorEdits | null>;
}

let current: DslAnalysis | null = null;

/** Sets who answers the analyses; null while no one does. */
export function setDslAnalysis(analysis: DslAnalysis | null): void {
    current = analysis;
}

/** Whoever answers the analyses, or null while no one does. */
export function dslAnalysis(): DslAnalysis | null {
    return current;
}
