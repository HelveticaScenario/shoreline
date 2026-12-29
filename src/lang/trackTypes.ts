import type { ShorelineNode } from './ast';
import type { TrackValueKind } from './kindSets';
import { missingGlobals } from './missingMembers';
import type { ScopeIndex } from './scope';
import { SL_TAP_TYPES } from './spanEmitter';
import { canBePicture, trackKindOf } from './trackKinds';

/**
 * The type of the name of a track whose value is `value`. It is read from how
 * the value is written, never from its type, so tracks can read each other
 * freely.
 */
export function trackTypeOf(value: ShorelineNode, scopes: ScopeIndex): string {
    const kind = trackKindOf(value, scopes);
    if (!kind && missingGlobals(scopes).length && canBePicture(value, scopes)) {
        // The global's own error is then the only one about what it makes.
        return 'any';
    }
    return SL_TAP_TYPES[kind ?? 'track'];
}

/** What to give a track of each kind, whose value the patch can then tell. */
const WRITTEN_KINDS: Record<
    TrackValueKind,
    { be: string; give: string; or?: string }
> = {
    bus: { be: 'a bus', give: '$bus(…) itself' },
    group: { be: 'a group', give: '$group(…) itself' },
    video: {
        be: 'a picture',
        give: 'the picture or $v.group(…) itself',
        or: ' If it is always a picture, write `as VideoSignal` after it.',
    },
};

/** What a track whose value may be of `kind`, unseen, says. */
export function unwrittenKindMessage(kind: TrackValueKind): string {
    const { be, give, or = '' } = WRITTEN_KINDS[kind];
    return `This track's value can be ${be}, but the patch can't tell from how it is written. Give the track ${give}, or a const or function that always gives one.${or}`;
}
