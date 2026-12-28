import { oncePer, type PatchSlotNode } from '@shoreline/lang';
import { isSamePatch, readPatch } from './patches';

const slotsIn = (text: string) => readPatch(text).tree.slots;

/** Whether some code is one statement that differs from another in its name only. */
export function isRenamed(was: string, text: string): boolean {
    const [[one, ...ones], [other, ...others]] = [was, text].map(slotsIn);
    return (
        one !== undefined &&
        other !== undefined &&
        ones.length + others.length === 0 &&
        isSameUnnamed(one, other)
    );
}

const unnamed = oncePer(({ name, sourceText }: PatchSlotNode) =>
    readPatch(name ? sourceText.replace(name, '_') : sourceText),
);

/** Whether two statements are the same but for their names. */
export const isSameUnnamed = (
    one: PatchSlotNode,
    other: PatchSlotNode,
): boolean => isSamePatch(unnamed(one), unnamed(other));
