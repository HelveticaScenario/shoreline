import { isIdentifier, type ShorelineNode } from './ast';
import { dotMember, unwrapExpression } from './nodeQueries';
import type { ScopeIndex } from './scope';
import { SL_TAP_TYPES } from './spanEmitter';

/** The globals that make a bus or a group track. */
const MIXERS: ReadonlyMap<string, keyof typeof SL_TAP_TYPES> = new Map([
    ['$bus', 'bus'],
    ['$group', 'group'],
]);

/** The global, `$bus` or `$group`, that `written` calls, if it calls one. */
function mixerCalled(
    written: ShorelineNode,
    scopes: ScopeIndex,
): string | null {
    const node = unwrapExpression(written);
    if (node.type !== 'CallExpression') {
        return null;
    }
    const { callee } = node;
    return isIdentifier(callee) &&
        MIXERS.has(callee.name) &&
        !scopes.resolve(callee)
        ? callee.name
        : null;
}

/**
 * The global that makes the track whose value is `written`: `$bus` or
 * `$group` when the value is written as its call, or as `.track(…)` of its
 * call, under any type assertions.
 */
export function trackMixerOf(
    written: ShorelineNode,
    scopes: ScopeIndex,
): string | null {
    const value = unwrapExpression(written);
    const track =
        value.type === 'CallExpression' ? dotMember(value.callee) : null;
    return track?.name === 'track'
        ? mixerCalled(track.object, scopes)
        : mixerCalled(value, scopes);
}

/**
 * The type of the name of a track whose value is `value`. It is read from how
 * the value is written, never from its type, so tracks can read each other
 * freely.
 */
export function trackTypeOf(value: ShorelineNode, scopes: ScopeIndex): string {
    return SL_TAP_TYPES[
        MIXERS.get(trackMixerOf(value, scopes) ?? '') ?? 'track'
    ];
}

/** What a track whose value is a bus or a group, not written as its call, says. */
export function unwrittenMixerMessage(kind: 'bus' | 'group'): string {
    return `A ${kind} track's value is written as $${kind}(…) itself, not held in a name or returned by a function.`;
}
