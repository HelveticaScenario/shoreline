import { type PatchSlotNode, readPatchTree } from '@shoreline/lang';

/** The slots of `source` that do something, in order: all but types. */
export const slotsOf = (source: string): PatchSlotNode[] =>
    readPatchTree(source).slots.filter(({ kind }) => kind !== 'type');

/** The code of each slot of `source` that does something, by id, in order. */
export const slotTextsOf = (source: string): Map<string, string> =>
    new Map(slotsOf(source).map(({ id, sourceText }) => [id, sourceText]));
