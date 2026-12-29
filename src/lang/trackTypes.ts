import { isIdentifier, isTrackStatement, type ShorelineNode } from './ast';
import { callArguments } from './astLiterals';
import type { TrackValueKind } from './kindSets';
import { missingGlobals } from './missingMembers';
import {
    dotMember,
    isFunction,
    returnedValues,
    unwrapAssertions,
} from './nodeQueries';
import type { ScopeIndex } from './scope';
import { SL_TAP_TYPES } from './spanEmitter';
import { canBePicture, CHANNELS, trackKindOf } from './trackKinds';
import { isPictureName, pictureMethod } from './videoNames';

/** A call of the method `name`. */
interface MethodCall {
    name: string;
    call: ShorelineNode;
}

/** Whether a method call shows that what it is called on is a picture. */
function makesPicture({ call, name }: MethodCall, scopes: ScopeIndex): boolean {
    const whose = pictureMethod(name);
    return (
        whose === 'picture' ||
        isPictureName(name) ||
        (whose === 'shared' &&
            callArguments(call).some(
                (arg) => trackKindOf(arg, scopes) === 'video',
            ))
    );
}

/** A chain of members and method calls, as it is written. */
interface Chain {
    start: ShorelineNode;
    calls: MethodCall[];
    /** How many members and calls follow the start. */
    length: number;
    /** It has a member that no picture has, as while a method is typed. */
    isUnfinished: boolean;
}

function chainOf(value: ShorelineNode): Chain {
    const chain: Chain = {
        calls: [],
        isUnfinished: false,
        length: 0,
        start: value,
    };
    while (true) {
        const { start } = chain;
        const call = start.type === 'CallExpression' ? start : null;
        const member = dotMember(call ? unwrapAssertions(call.callee) : start);
        if (!member) {
            return chain;
        }
        const { name, object } = member;
        if (call) {
            chain.calls.push({ call, name });
            chain.isUnfinished ||= name === 'pipe' && givesUnfinished(call);
        } else {
            chain.isUnfinished ||= !CHANNELS.has(name);
        }
        chain.length += 1;
        chain.start = object;
    }
}

/** Whether a function given to `call` gives an unfinished chain. */
const givesUnfinished = (call: ShorelineNode): boolean =>
    callArguments(call).some(
        (arg) =>
            isFunction(arg) &&
            returnedValues(arg).some((value) => chainOf(value).isUnfinished),
    );

/**
 * What a track is while its `value`, a chain that starts from the track's own name,
 * is typed: a picture once a method shows it, and either a sound or a picture
 * before the first method. Null for any other value.
 */
function kindBeingTyped(
    value: ShorelineNode,
    scopes: ScopeIndex,
): 'video' | 'either' | null {
    const { calls, isUnfinished, length, start } = chainOf(value);
    const binding = isIdentifier(start) ? scopes.resolve(start) : null;
    const isOwnName =
        binding?.kind === 'track' &&
        scopes.parentOf(binding.node) === scopes.parentOf(value);
    if (!isOwnName || !isUnfinished) {
        return null;
    }
    // This reads what each method is given, which takes a read of every track.
    if (calls.some((call) => makesPicture(call, scopes))) {
        return 'video';
    }
    return length === 1 ? 'either' : null;
}

/** The type of a name that has the members of a sound and those of a picture. */
const EITHER_TAP = `${SL_TAP_TYPES.track} & ${SL_TAP_TYPES.video}`;

/**
 * The type of the name of a track whose value is `value`. It is read from how
 * the value is written, never from its type, so tracks can read each other
 * freely.
 */
export function trackTypeOf(value: ShorelineNode, scopes: ScopeIndex): string {
    const kind = trackKindOf(value, scopes) ?? kindBeingTyped(value, scopes);
    if (!kind && missingGlobals(scopes).length && canBePicture(value, scopes)) {
        // The global's own error is then the only one about what it makes.
        return 'any';
    }
    return kind === 'either' ? EITHER_TAP : SL_TAP_TYPES[kind ?? 'track'];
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

/**
 * What a track whose value may be of `kind`, unseen, says. An error elsewhere gives
 * the track's `name`.
 */
export function unwrittenKindMessage(
    kind: TrackValueKind,
    name?: string,
): string {
    const { be, give, or = '' } = WRITTEN_KINDS[kind];
    const track = name === undefined ? 'This track' : `The track ${name}`;
    return `${track}'s value can be ${be}, but the patch can't tell from how it is written. Give the track ${give}, or a const or function that always gives one.${or}`;
}

/**
 * The error for a method `name`, which only a picture has, of the track that
 * `track` names, when that can be a picture that the patch does not tell. Null for
 * any other.
 */
export function missingOnUntoldMessage(
    name: string,
    track: ShorelineNode,
    scopes: ScopeIndex,
): string | null {
    if (pictureMethod(name) !== 'picture' && !isPictureName(name)) {
        return null;
    }
    const binding = isIdentifier(track) ? scopes.resolve(track) : null;
    const label = binding && scopes.parentOf(binding.node);
    return isTrackStatement(label) && canBePicture(label.body, scopes)
        ? unwrittenKindMessage('video', binding!.name)
        : null;
}
