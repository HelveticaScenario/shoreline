import { useRef, type KeyboardEvent } from 'react';
import { openNode, type TreeContextValue } from './workspaceTreeContext';

/** How long after a letter the next one continues the same search, in
 *  milliseconds. */
const TYPE_AHEAD_MS = 600;

/**
 * The capture-phase key handler for the keys react-arborist handles in a way
 * the explorer cannot use: Enter opens the focused entry, Tab leaves the tree
 * and typing a name's first letters, in either case, focuses it.
 */
export function useTreeKeys(
    ctx: Pick<
        TreeContextValue,
        'actions' | 'renamingPath' | 'tree' | 'workspaceRoot'
    >,
) {
    const search = useRef({ at: 0, term: '' });

    const typeAhead = (letter: string, at: number) => {
        const { at: last, term } = search.current;
        search.current = {
            at,
            term:
                (at - last < TYPE_AHEAD_MS ? term : '') + letter.toLowerCase(),
        };
        const tree = ctx.tree.current;
        const match = tree?.visibleNodes.find((node) =>
            node.data.name.toLowerCase().startsWith(search.current.term),
        );
        if (match) tree?.focus(match.id);
    };

    return (e: KeyboardEvent) => {
        if ((e.target as Element).closest('input')) {
            return;
        }
        const hasModifier = e.ctrlKey || e.metaKey || e.altKey;
        if (e.key === 'Tab' && !e.shiftKey) {
            // The browser moves the focus on from the row.
            e.stopPropagation();
        } else if (e.key === 'Enter') {
            const node = ctx.tree.current?.focusedNode;
            if (node) {
                e.preventDefault();
                openNode(node, ctx, false);
            }
        } else if (
            e.key.length === 1 &&
            !hasModifier &&
            e.key !== ' ' &&
            e.key !== '*'
        ) {
            e.stopPropagation();
            typeAhead(e.key, e.timeStamp);
        }
    };
}
