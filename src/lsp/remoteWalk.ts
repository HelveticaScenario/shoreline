import type { Node as RemoteNode } from 'typescript-7/ast';

/**
 * Visits `root` and what is in it, each node before its children; `false`
 * keeps it out of a node's children. It is `walkAst` for the checker's nodes,
 * which nest as deep.
 */
export function walkRemote(
    root: RemoteNode,
    enter: (node: RemoteNode) => boolean | void,
): void {
    const left = [root];
    for (let node = left.pop(); node; node = left.pop()) {
        if (enter(node) === false) {
            continue;
        }
        const children: RemoteNode[] = [];
        node.forEachChild((child) => {
            children.push(child);
        });
        for (const child of children.reverse()) {
            left.push(child);
        }
    }
}
