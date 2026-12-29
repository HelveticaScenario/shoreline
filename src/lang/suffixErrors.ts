/** What is wrong after the `$` of a track's label. */
import type { ShorelineNode, TrackStatement } from './ast';
import type { ScopeIndex } from './scope';
import {
    canBePicture,
    canBePictureGroup,
    isPictureGroup,
    trackKindOf,
} from './trackKinds';
import {
    notAPictureGroupMessage,
    pictureAsGroupMessage,
    pictureInSoundGroupMessage,
    pictureNumberError,
    soundInPictureGroupMessage,
} from './videoErrors';

/** Why the label `raw` of the value `body` cannot end in the name of the other track. */
function groupError(
    raw: string,
    body: ShorelineNode,
    { body: target, name: { value: group } }: TrackStatement,
    scopes: ScopeIndex,
): string | null {
    const kind = trackKindOf(body, scopes);
    const targetKind = trackKindOf(target, scopes);
    if (kind === 'video') {
        if (targetKind === 'group') {
            return pictureInSoundGroupMessage(raw, group);
        }
        return canBePictureGroup(target, scopes)
            ? null
            : notAPictureGroupMessage(raw, group);
    }
    if (targetKind === 'video' && !canBePictureGroup(target, scopes)) {
        return pictureAsGroupMessage(raw, group);
    }
    return isPictureGroup(target, scopes) &&
        kind !== 'bus' &&
        !canBePicture(body, scopes)
        ? soundInPictureGroupMessage(raw, group)
        : null;
}

/** The error for a `track` that plays into itself through its groups. */
function groupCycleError(
    { label, name }: TrackStatement,
    tracks: ReadonlyMap<string, TrackStatement>,
): string | null {
    const visited = new Set<string>([name.value]);
    let cursor = label.parsed.group;
    while (cursor !== null && !visited.has(cursor)) {
        visited.add(cursor);
        cursor = tracks.get(cursor)?.label.parsed.group ?? null;
    }
    return cursor === null
        ? null
        : `\`${label.raw}\`: ${name.value} plays back into ${cursor} (group cycle)`;
}

/**
 * Why the label of `track` cannot end as it does, or null when it can: in the
 * number of a picture that there is not, or in a group that none of `tracks`
 * declares, that takes other tracks, or that plays back into itself.
 */
export function suffixError(
    track: TrackStatement,
    tracks: ReadonlyMap<string, TrackStatement>,
    scopes: ScopeIndex,
): string | null {
    const { body, label } = track;
    const { group } = label.parsed;
    if (group === null) {
        return trackKindOf(body, scopes) === 'video'
            ? pictureNumberError(label.raw)
            : null;
    }
    const target = tracks.get(group);
    return target
        ? (groupError(label.raw, body, target, scopes) ??
              groupCycleError(track, tracks))
        : `\`${label.raw}\`: there is no track named ${group}`;
}
