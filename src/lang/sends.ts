import { isNode, type ShorelineNode } from './ast';

/** A part of a `sends` option: a bus, or the elements of a `[bus, level]` pair. */
interface SendEntry {
    node: ShorelineNode;
    pair: ShorelineNode[] | null;
}

/** The elements of `node` less any holes, or null if it is no array. */
export function entriesOf(node: ShorelineNode): ShorelineNode[] | null {
    return node.type === 'ArrayExpression'
        ? node.elements.filter(isNode)
        : null;
}

/** The parts of a `sends` option: the whole of it, or each element of a list. */
export function sendEntries(
    value: ShorelineNode,
    isBus: (node: ShorelineNode) => boolean,
): SendEntry[] {
    const entries = entriesOf(value);
    const isPair =
        entries?.length === 2 && !entries.some(entriesOf) && !isBus(entries[1]);
    return !entries || isPair
        ? [{ node: value, pair: entries }]
        : entries.map((node) => ({ node, pair: entriesOf(node) }));
}
