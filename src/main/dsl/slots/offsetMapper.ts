import {
    offsetAfter,
    oncePer,
    type PatchDocumentTree,
    tokenEdits,
} from '@shoreline/lang';
import type { LocationFrame } from './locationRemap';

/**
 * Where an offset of `from`'s program is in `tree`: at the same character of
 * the same slot, or at the start of the name written over the one that starts
 * there. Null for a space, for text that is gone, and in a slot that is gone
 * or has been edited so that it does not parse.
 */
export function buildOffsetMapper(
    from: LocationFrame,
    tree: PatchDocumentTree,
): (offset: number) => number | null {
    const places = from.ranges.flatMap(({ end, id, start }) => {
        const text = from.text.slice(start, end);
        const live = tree.byId.get(id);
        return live && (!live.broken || live.sourceText === text)
            ? [{ end, live, start, text }]
            : [];
    });
    const editsOf = oncePer(({ live, text }: (typeof places)[number]) =>
        tokenEdits(text, live.sourceText),
    );
    return (offset) => {
        const place = places.find(
            ({ end, start }) => start <= offset && offset < end,
        );
        if (!place || !/\S/.test(from.text[offset])) {
            return null;
        }
        const { live, start, text } = place;
        const at = offset - start;
        const local = offsetAfter(
            editsOf(place).filter(
                (edit) =>
                    edit.start !== at ||
                    !/^[\p{L}\p{N}_$]*$/u.test(
                        text.slice(edit.start, edit.end) + edit.text,
                    ),
            ),
            at,
        );
        return local === null ? null : live.span.start + local;
    };
}
