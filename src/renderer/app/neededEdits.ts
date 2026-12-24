import type { SessionNeededEdit, SessionPeer } from '../../shared/sessionTypes';

const listed = new Intl.ListFormat('en', { type: 'conjunction' });

const each = (items: readonly string[]) => listed.format([...new Set(items)]);

/**
 * Says whose edits an update makes no sense without, and whether they can be
 * brought in or are still being written.
 */
export function neededEditsMessage(
    edits: readonly SessionNeededEdit[],
    isUnfinished: boolean,
    peers: readonly Pick<SessionPeer, 'id' | 'name'>[],
): string {
    const nameOf = ({ peerId }: SessionNeededEdit) =>
        peers.find(({ id }) => id === peerId)?.name ?? 'someone who left';
    const what = each(edits.map(({ statement }) => `\`${statement}\``));
    const who = each(edits.map(nameOf));
    return isUnfinished
        ? `Your update needs edits to ${what} by ${who} that are not finished yet.`
        : `Your update needs edits to ${what} by ${who} that are not playing yet.`;
}
