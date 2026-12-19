import { newId, type UpdateRecord } from './historyRecords';
import type { HeadNode, Heard } from './historyRecorderTypes';

/**
 * The node that sounds once an audition of `plays` lands playing `source`:
 * `plays` itself when it plays its text, else a new update following it,
 * which `record` holds for writing. Neither moves the history's update head,
 * so the buffer's next run follows its own lineage.
 */
export function soundAudition(
    plays: HeadNode,
    source: string,
    { bar, bpm, ts }: Heard,
    author: string | undefined,
): { node: HeadNode; record?: UpdateRecord } {
    if (source === plays.src) {
        return { node: plays };
    }
    const record: UpdateRecord = {
        bar,
        bpm,
        facets: [],
        id: newId(),
        p: [plays.id],
        src: source,
        t: 'u',
        ts,
        ...(author ? { by: author } : {}),
    };
    return { node: { id: record.id, src: source }, record };
}
