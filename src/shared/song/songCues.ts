import type { SongRef } from '@shoreline/lang';
import type { CueRef } from '../../song/protocol';
import { HISTORY_NAME_MAX } from '../historyTypes';

/** What a cue plays, as the song's state and its problems name it. */
export function cueLabel(ref: CueRef): string {
    const label =
        typeof ref === 'string'
            ? ref
            : Object.entries(ref)
                  .map(([slot, name]) => `${slot}: ${name}`)
                  .join(', ');
    return label.slice(0, 4 * HISTORY_NAME_MAX);
}

/** What `ref` cues, written out, or null for a ref the script computes. */
export function writtenCue(ref: SongRef): CueRef | null {
    const { target } = ref;
    if (target.kind === 'node') {
        return target.name;
    }
    if (target.kind === 'dynamic') {
        return null;
    }
    const map: Record<string, string> = {};
    for (const { name, slot } of target.entries) {
        if (name === null || slot === null) {
            return null;
        }
        map[slot] = name;
    }
    return map;
}
