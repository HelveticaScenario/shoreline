import type { QueuedTrigger } from '@modular/core';
import type {
    SessionNeededEdit,
    SessionPlaybackRunResult,
} from '../../shared/sessionTypes';
import type { Moment } from './changes/moments';
import { compose, type Update } from './changes/needs';
import type { ComingRun } from './comingRun';

/** An update, with the text it is of as it was when it was asked for. */
export interface AskedRun {
    /** The edits of others that it plays too if it needs them. */
    accepted: readonly SessionNeededEdit[];
    moment: Moment;
    normalized: string;
    run: ComingRun;
    senderId: string;
    source: string;
    trigger: QueuedTrigger;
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
 * What the update plays, or the edits of others it needs first. Throws if the
 * sender's own edits are not ready.
 */
export function composeAsked({
    accepted,
    moment,
    senderId,
}: Pick<AskedRun, 'accepted' | 'moment' | 'senderId'>):
    | { kind: 'plays'; source: string }
    | Extract<SessionPlaybackRunResult, { kind: 'needs' }> {
    const { needs, problems, source } = compose(moment.state, senderId);
    const own = problems.filter(({ author }) => author === senderId);
    if (own.length > 0 || (needs.length === 0 && source === null)) {
        throw new Error(unreadyMessage(needs.length === 0 ? problems : own));
    }
    const edits = needs.map(({ author, what }) => ({
        peerId: author,
        statement: what,
    }));
    const isAccepted = edits.every(({ peerId, statement }) =>
        accepted.some(
            (each) => each.peerId === peerId && each.statement === statement,
        ),
    );
    return source !== null && isAccepted
        ? { kind: 'plays', source }
        : { edits, isUnfinished: source === null, kind: 'needs' };
}
