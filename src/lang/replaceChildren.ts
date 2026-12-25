import { isOpenNode, type OpenNode } from './nodeBase';

/** Replaces each direct child of `node`, in place, with what `replace` returns. */
export function replaceChildren(
    node: OpenNode,
    replace: (child: OpenNode, key: string) => OpenNode,
): void {
    for (const key of Object.keys(node)) {
        if (key === 'comments') {
            continue;
        }
        const value = node[key];
        if (Array.isArray(value)) {
            value.forEach((item, index) => {
                if (isOpenNode(item)) {
                    value[index] = replace(item, key);
                }
            });
        } else if (isOpenNode(value)) {
            node[key] = replace(value, key);
        }
    }
}
