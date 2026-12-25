import type * as Y from 'yjs';
import type { EditKind } from '../../shared/sessionTypes';

export interface DocTextMutation {
    filePath: string;
    beforeText: string;
    afterText: string;
    delta: Y.YTextEvent['delta'];
    /** Who made it, or null for a change no performer made. */
    author: string | null;
    kind: EditKind;
}

/** Where an edit to a tracked doc came from, as its transaction's origin. */
export class EditOrigin {
    constructor(
        /** The editor here, another performer's, or this process itself. */
        readonly from: 'renderer' | 'peer' | 'host',
        readonly kind: EditKind,
        /** Who made it, if it is known. */
        readonly author?: string,
    ) {}
}

/** Reports every later text change of `entry`'s doc, except its first content. */
export function observeTextMutations(
    text: Y.Text,
    entry: { readonly path: string },
    onMutation: (mutation: DocTextMutation) => void,
): void {
    let lastText = text.toJSON();
    text.observe(({ delta }, { origin }) => {
        const beforeText = lastText;
        const afterText = text.toJSON();
        lastText = afterText;
        if (!(origin instanceof EditOrigin) || beforeText === afterText) {
            return;
        }
        onMutation({
            afterText,
            author: origin.author ?? null,
            beforeText,
            delta,
            filePath: entry.path,
            kind: origin.kind,
        });
    });
}
