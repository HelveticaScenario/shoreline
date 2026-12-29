import {
    CompletionItemKind,
    type CompletionItem,
} from 'vscode-languageserver-protocol';
import {
    isGlobal,
    isPictureGroup,
    labelParts,
    leadingWord,
    rootOf,
    trackKindOf,
    trackNameError,
    type TrackStatement,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';
import { labelPictures } from './pictureCompletions';

/**
 * What can go after the `$` of a track's label at `offset`: groups of what its
 * value is, and numbers of pictures if that is a picture. `only` is whether the
 * text is sure to be a label, rather than a variable.
 */
export function groupCompletions(
    doc: OpenDocumentState,
    offset: number,
): { items: CompletionItem[]; only: boolean } | null {
    const word = leadingWord(doc.parsed.program, offset);
    if (!word) {
        return null;
    }
    const text = doc.text.slice(word.start, word.end);
    const { name, prefixLength, suffix } = labelParts(text);
    const suffixStart = word.start + prefixLength + name.length + 1;
    if (
        suffix === null ||
        offset < suffixStart ||
        trackNameError(name) !== null
    ) {
        return null;
    }
    const span = { end: word.end, start: suffixStart };
    const range = rangeFromOffsets(doc.lines, span);
    const itemsFor = (
        detail: string,
        sortText: string,
        isGroup: (track: TrackStatement) => boolean,
    ): CompletionItem[] =>
        doc.validation.validTracks
            .filter((track) => track.name.value !== name && isGroup(track))
            .map(({ name: { value } }) => ({
                detail,
                kind: CompletionItemKind.Variable,
                label: value,
                sortText,
                textEdit: { newText: value, range },
            }));
    const pictureGroups = (sortText: string) =>
        itemsFor('Picture group', sortText, ({ body }) =>
            isPictureGroup(body, doc.scopes),
        );
    if (word.value && trackKindOf(word.value, doc.scopes) === 'video') {
        const numbers = labelPictures(doc, name, span);
        // The numbers sort as `01` to `15`.
        return { items: [...numbers, ...pictureGroups('2')], only: true };
    }
    const soundGroups = itemsFor('Track group', '0', ({ body }) => {
        const root = rootOf(body, doc.scopes);
        return isGlobal(root, doc.scopes) && root.name === '$group';
    });
    return {
        items: word.value
            ? soundGroups
            : [...soundGroups, ...pictureGroups('0')],
        only: word.isLabel,
    };
}
