import { type PatchSlotNode, readPatchTree } from '@shoreline/lang';

/** The slots of `source` that do something, in order: all but types. */
export const slotsOf = (source: string): PatchSlotNode[] =>
    readPatchTree(source).slots.filter(({ kind }) => kind !== 'type');
