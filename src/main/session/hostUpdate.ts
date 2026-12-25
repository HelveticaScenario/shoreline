import type { QueuedTrigger } from '@modular/core';
import type { SessionPlaybackRunResult } from '../../shared/sessionTypes';
import type { Moment } from './changes/moments';
import type { Update } from './changes/needs';
import type { HostSlotClaims } from './hostSlotClaims';

/** An update, with the text it is of as it was when it was asked for. */
export interface AskedRun {
    moment: Moment | null;
    normalized: string;
    senderId: string;
    source: string;
    trigger: QueuedTrigger;
    withNeeds: boolean;
}

/** Why a performer's own edits cannot play. */
function unreadyMessage(problems: Update['problems']): string {
    const lost = problems.find(({ name }) => name !== null);
    if (lost) {
        return `Your edits take out \`${lost.name}\`, which is still used on line ${lost.line}.`;
    }
    const lines = [...new Set(problems.map(({ line }) => line))];
    const where = `line${lines.length > 1 ? 's' : ''} ${lines.join(', ')}`;
    return `Your edits are not finished (${where}). Complete them, then update again.`;
}

/**
 * What the update plays, or the edits of others it needs first. Null if
 * another buffer plays, so that everything in this one does. Throws if the
 * sender's own edits are not ready.
 */
export function composeAsked(
    slotClaims: HostSlotClaims,
    {
        moment,
        normalized,
        senderId,
        withNeeds,
    }: Pick<AskedRun, 'moment' | 'normalized' | 'senderId' | 'withNeeds'>,
):
    | { kind: 'plays'; source: string }
    | Extract<SessionPlaybackRunResult, { kind: 'needs' }>
    | null {
    if (!moment) {
        return null;
    }
    const compose = (withOthers: boolean) =>
        slotClaims.composeUpdate(normalized, moment, senderId, withOthers);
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
        return { kind: 'plays', source: whole.source };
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
