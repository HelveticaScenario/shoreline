import { diffEdits, type SourceEdit } from '@shoreline/lang';
import * as Y from 'yjs';
import {
    applyLocalChangesToYText,
    yDeltaToEditOps,
    type LocalContentChange,
    type LocalEdit,
} from './yjsModelOps';

const toChange = ({ end, start, text }: SourceEdit): LocalContentChange => ({
    rangeLength: end - start,
    rangeOffset: start,
    text,
});

/**
 * `edits`, made one after another to a text that read `from`, as edits of one
 * that reads `onto`. What differs between the two merges with them as another
 * peer's edits would.
 */
export function rebaseEdits(
    edits: readonly LocalEdit[],
    from: string,
    onto: string,
): LocalEdit[] {
    const ours = new Y.Doc();
    ours.getText().insert(0, from);
    const theirs = new Y.Doc();
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(ours));
    applyLocalChangesToYText(
        theirs,
        theirs.getText(),
        diffEdits(from, onto).map(toChange),
        '',
    );
    let rebased: LocalContentChange[] = [];
    theirs.getText().observe(({ delta }) => {
        rebased = yDeltaToEditOps(delta).map(toChange);
    });
    ours.on('update', (update: Uint8Array) => Y.applyUpdate(theirs, update));
    return edits.map(({ changes, origin }) => {
        rebased = [];
        applyLocalChangesToYText(ours, ours.getText(), changes, origin);
        return { changes: rebased, origin };
    });
}
