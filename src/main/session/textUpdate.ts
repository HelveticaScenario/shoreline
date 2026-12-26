import * as decoding from 'lib0/decoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';

/** The root type of a doc that holds its file's text. */
export const CONTENT_KEY = 'content';

function isText(item: Y.Item): boolean {
    const { content, parentSub } = item;
    // Until it is in a doc, it names its root type, or none beside other text.
    const parent: unknown = item.parent;
    return (
        (parent === null || parent === CONTENT_KEY) &&
        parentSub === null &&
        (content instanceof Y.ContentDeleted ||
            (content instanceof Y.ContentString && !content.str.includes('\r')))
    );
}

/**
 * Whether a sync message from a peer brings a doc only text with LF line ends.
 * A `Y.Text` counts anything else in the offsets of what follows it, though its
 * text does not show it, so edits made by offset in that text would miss.
 */
export function bringsOnlyText(message: Uint8Array): boolean {
    try {
        const decoder = decoding.createDecoder(message);
        if (
            decoding.readVarUint(decoder) === syncProtocol.messageYjsSyncStep1
        ) {
            return true;
        }
        const update = decoding.readVarUint8Array(decoder);
        return Y.decodeUpdate(update).structs.every(
            (struct) => !(struct instanceof Y.Item) || isText(struct),
        );
    } catch {
        return false;
    }
}
