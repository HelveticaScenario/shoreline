import type { SourceSpan } from '@shoreline/lang';
import { joined, type Made } from './backlog';
import { type State, textOf } from './changes';
import { hasCode } from './finding';
import { placesOf } from './places';

/** An edit as it was made, and the state that it was made to. */
export interface Logged {
    readonly before: State;
    readonly made: Made;
}

/** How many edits back the one that an undo takes back is looked for. */
export const LOGGED = 500;

/** What an undo takes back. */
export interface Reversed {
    /** The state that the edit was made to. */
    readonly before: State;
    /** Where that had what the edit replaced. */
    readonly start: number;
    /** Who had written all the code that is there once it was made, if one did. */
    readonly leftTo: string | null;
    /** Whether all the code that it replaced was its author's own. */
    readonly wasOwn: boolean;
}

/**
 * The latest edit in `log` that `made` undoes, whether it was made at once or key
 * by key. `state` is what the last of them left.
 */
export function reversedIn(
    log: readonly Logged[],
    state: State,
    made: Made,
): Reversed | undefined {
    if (made.kind !== 'undo') {
        return undefined;
    }
    // From where to where `made` can have started after edit `k`.
    let [first, last] = [made.start, made.start];
    for (let k = log.length - 1; k >= 0; k--) {
        const { end, start, text } = log[k].made;
        let one: Made | null = log[k].made;
        for (let i = k; one && one.author === made.author; i--) {
            const isUndone =
                one.gone === made.text &&
                one.text === made.gone &&
                first <= one.start &&
                one.start <= last;
            if (isUndone) {
                const { before } = log[i];
                const after = log.at(k + 1)?.before ?? state;
                return {
                    before,
                    leftTo: ownerOf(after, {
                        end: one.start + one.text.length,
                        start: one.start,
                    }),
                    start: one.start,
                    wasOwn: ownerOf(before, one) === made.author,
                };
            }
            const prior: Made | undefined = log[i - 1]?.made;
            one = prior ? joined(prior, one) : null;
        }
        const stop = start + text.length;
        if (first > start) {
            first = first < stop ? start : first - stop + end;
        }
        if (last >= start) {
            last = last < stop ? end : last - stop + end;
        }
    }
    return undefined;
}

/** Who wrote all the code in a stretch of the text, if one performer did. */
function ownerOf(state: State, { end, start }: SourceSpan): string | null {
    const text = textOf(state);
    const owners = new Set<string | null>();
    let at = start;
    const add = (to: number, owner: string | null) => {
        if (hasCode(text.slice(at, to))) {
            owners.add(owner);
        }
        at = Math.max(at, to);
    };
    for (const { change, ...place } of placesOf(state.changes)) {
        if (place.start < end && start < place.end) {
            add(place.start, null);
            add(Math.min(place.end, end), change.owner);
        }
    }
    add(end, null);
    return owners.size === 1 ? [...owners][0] : null;
}
