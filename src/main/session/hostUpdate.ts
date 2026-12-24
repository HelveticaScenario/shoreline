import type { QueuedTrigger } from '@modular/core';
import type { SessionPlaybackRunResult } from '../../shared/sessionTypes';
import type { Update } from '../../structure/sharedPatch';
import type { HostSlotClaims } from './hostSlotClaims';
import type { BufferMoment } from './sharedBuffers';

/** An update, with the text it is of as it was when it was asked for. */
export interface AskedRun {
    moment: BufferMoment | null;
    normalized: string;
    senderId: string;
    source: string;
    trigger: QueuedTrigger;
    withNeeds: boolean;
}

/** Why a performer's own edits cannot play. */
function unreadyMessage(problems: Update['problems']): string {
    const lost = problems.find(({ name }) => name !== null);
    const lines = new Set(problems.flatMap(({ line }) => line ?? []));
    if (lost) {
        const where = lost.line === null ? '' : ` on line ${lost.line}`;
        return `Your edits take out \`${lost.name}\`, which is still used${where}.`;
    }
    const where =
        lines.size === 0
            ? ''
            : ` (line${lines.size > 1 ? 's' : ''} ${[...lines].join(', ')})`;
    return `Your edits are not finished${where}. Complete them, then update again.`;
}

/**
 * What the update plays, or the edits of others it needs first. Null if
 * another buffer plays, so that everything in this one does. Throws if the
 * sender's own edits are not ready.
 */
export function composeAsked(
    slotClaims: HostSlotClaims,
    { moment, normalized, senderId, source, withNeeds }: AskedRun,
):
    | { kind: 'plays'; source: string; update: Update }
    | Extract<SessionPlaybackRunResult, { kind: 'needs' }>
    | null {
    const at = moment ?? slotClaims.momentOf(normalized, source);
    if (!at) {
        return null;
    }
    const compose = (withOthers: boolean) =>
        slotClaims.composeUpdate(normalized, at, senderId, withOthers);
    const alone = compose(false);
    if (!alone) {
        return null;
    }
    const isAlone = alone.needs.length === 0;
    const own = alone.problems.filter(({ author }) => author === senderId);
    if (own.length > 0 || (isAlone && alone.source === null)) {
        throw new Error(unreadyMessage(isAlone ? alone.problems : own));
    }
    const whole = isAlone ? alone : compose(true)!;
    if (whole.source !== null && (isAlone || withNeeds)) {
        return { kind: 'plays', source: whole.source, update: whole };
    }
    return {
        edits: alone.needs.map(({ author, what }) => ({
            peerId: author,
            statement: what,
        })),
        isUnfinished: whole.source === null,
        kind: 'needs',
    };
}
