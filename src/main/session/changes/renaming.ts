import type { PatchSlotNode } from '@shoreline/lang';
import type { Change, State } from './changes';
import { readPatch } from './patches';

/**
 * The other halves of the renames that `plays` have one half of. A renamed
 * statement is a deleted one and a new one beside it, and someone else can take
 * the new one by typing in it. An update with one half would have the statement
 * under both names or under neither.
 */
export function otherHalves(
    state: State,
    plays: ReadonlySet<Change>,
): Change[] {
    const { changes } = state;
    return changes.flatMap((gone, k) => {
        const made = [changes[k - 1], changes[k + 1]].find(
            (beside) => beside && isRenamedAs(state, gone, beside),
        );
        return !made || plays.has(gone) === plays.has(made)
            ? []
            : [plays.has(gone) ? made : gone];
    });
}

/** Whether `gone` deletes what its performer renamed, and `made` is that since. */
function isRenamedAs(
    { playing, taken }: State,
    gone: Change,
    made: Change,
): boolean {
    if (gone.text !== '' || made.owner === gone.owner) {
        return false;
    }
    const deleted = slotsIn(playing.slice(gone.from, gone.to)).map(codeUnnamed);
    const now = slotsIn(made.text);
    return taken.some(
        ({ from, owner, text, to }) =>
            owner === gone.owner &&
            (to === gone.from || from === gone.to) &&
            slotsIn(text).some(
                (slot) =>
                    slot.name !== null &&
                    deleted.includes(codeUnnamed(slot)) &&
                    now.some(
                        (each) =>
                            each.name === slot.name ||
                            codeUnnamed(each) === codeUnnamed(slot),
                    ),
            ),
    );
}

const slotsIn = (text: string) => readPatch(text).tree.slots;

/** What a statement reads as without its name. */
const codeUnnamed = ({ name, sourceText }: PatchSlotNode) =>
    sourceText.trimEnd().replace(name ?? '', '');
