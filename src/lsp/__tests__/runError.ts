import { runPatch } from '../../main/dsl/__tests__/runPatch';

/** What running `patch` says, without the value it got and the line. */
export function runError(patch: string): string | null {
    try {
        runPatch(patch);
        return null;
    } catch (error) {
        return String(error)
            .replace(/^.*DSL execution error: (?:\w+: )?/, '')
            .replace(/(?:, got .*)? \(line \d+\)$/s, '');
    }
}
