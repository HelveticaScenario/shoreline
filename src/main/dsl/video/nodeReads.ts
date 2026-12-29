import type { VideoNode, VideoValue } from '../../../shared/video/videoGraph';

/**
 * The ids of the nodes that `roots` read, theirs included. `onDelay` hears of
 * each frame delay they read, and may answer with another value to follow.
 */
export function reachedNodes(
    roots: readonly VideoValue[],
    byId: ReadonlyMap<string, VideoNode>,
    onDelay?: (key: string) => VideoValue | undefined,
): ReadonlySet<string> {
    const reached = new Set<string>();
    const queue = [...roots];
    for (const value of queue) {
        if (value.kind !== 'node' || reached.has(value.id)) continue;
        reached.add(value.id);
        const { inputs, resource } = byId.get(value.id)!;
        queue.push(...Object.values(inputs));
        if (resource?.kind === 'delay') {
            const input = onDelay?.(resource.key);
            if (input !== undefined) queue.push(input);
        }
    }
    return reached;
}

/**
 * The nodes that `roots` read, theirs included, each after those it reads. Their
 * order follows from `roots` alone, whatever else the patch draws.
 */
export function orderedNodes(
    roots: readonly VideoValue[],
    byId: ReadonlyMap<string, VideoNode>,
): VideoNode[] {
    const ordered = new Set<VideoNode>();
    const nodeOf = (value: VideoValue) =>
        value.kind === 'node' ? byId.get(value.id)! : null;
    for (const root of roots) {
        const open = [nodeOf(root)];
        while (open.length > 0) {
            const node = open.at(-1);
            const unread = Object.values(node?.inputs ?? {})
                .map(nodeOf)
                .find((input) => input && !ordered.has(input));
            if (unread) {
                open.push(unread);
                continue;
            }
            if (node) ordered.add(node);
            open.pop();
        }
    }
    return [...ordered];
}
