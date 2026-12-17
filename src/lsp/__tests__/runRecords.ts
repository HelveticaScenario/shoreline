import { loadWav, runPatch } from '../../main/dsl/__tests__/runPatch';
import type { RunRecords } from '../protocol';

/** What a run of `source` records. */
export function runRecords(
    source: string,
    { uri = 'file:///run.sl', version = 1 } = {},
): RunRecords {
    const run = runPatch(source, { loaders: { wav: loadWav } });
    return {
        mono: run.moduleChannels,
        outputs: run.outputResolutions,
        uri,
        version,
    };
}
