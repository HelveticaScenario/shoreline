/** The numbers of pictures, where a patch can write one. */
import {
    CompletionItemKind,
    type CompletionItem,
} from 'vscode-languageserver-protocol';
import {
    isPictureNumber,
    nodesAt,
    pictureNumberOf,
    trackKindOf,
    type SourceSpan,
} from '@shoreline/lang';
import { MAX_PICTURE } from '../shared/video/videoMix';
import type { OpenDocumentState } from './documentStore';
import { rangeFromOffsets } from './lspHelpers';
import { isVideoCall } from './videoCalls';

/** The names of the tracks that play into each picture, by its number. */
function playedPictures({
    scopes,
    validation,
}: OpenDocumentState): Map<number, string[]> {
    const pictures = new Map<number, string[]>();
    for (const { body, label, name } of validation.validTracks) {
        const picture = pictureNumberOf(label.parsed);
        if (isPictureNumber(picture) && trackKindOf(body, scopes) === 'video') {
            const names = pictures.get(picture) ?? [];
            pictures.set(picture, [...names, name.value]);
        }
    }
    return pictures;
}

/** An item that writes the number `picture` over `span`. */
function pictureItem(
    doc: OpenDocumentState,
    span: SourceSpan,
    picture: number,
    names: readonly string[],
): CompletionItem {
    const kind = picture === 0 ? 'Screen' : 'Picture';
    return {
        detail: names.length > 0 ? `${kind}: ${names.join(', ')}` : kind,
        kind: CompletionItemKind.Value,
        label: String(picture),
        sortText: String(picture).padStart(2, '0'),
        textEdit: {
            newText: String(picture),
            range: rangeFromOffsets(doc.lines, span),
        },
    };
}

/**
 * The pictures that the track `name` can play into, as what `span` of its label
 * holds. The screen takes no number.
 */
export function labelPictures(
    doc: OpenDocumentState,
    name: string,
    span: SourceSpan,
): CompletionItem[] {
    const played = playedPictures(doc);
    return Array.from({ length: MAX_PICTURE }, (_, i) =>
        pictureItem(
            doc,
            span,
            i + 1,
            (played.get(i + 1) ?? []).filter((other) => other !== name),
        ),
    );
}

/** From the callee of a call to a first argument of no more than a word. */
const FIRST_ARGUMENT = /^\s*(?:\?\.\s*)?\(\s*([\w$]*)$/;

/**
 * The pictures that some track plays into, if `offset` is where `$v.src` takes
 * the number of one.
 */
export function readPictures(
    doc: OpenDocumentState,
    offset: number,
): CompletionItem[] | null {
    const call = nodesAt(doc.parsed.program, offset - 1).findLast(
        ({ type }) => type === 'CallExpression',
    );
    if (!call || !isVideoCall(call, 'src', doc.scopes)) {
        return null;
    }
    const typed = FIRST_ARGUMENT.exec(doc.text.slice(call.callee.end, offset));
    if (!typed) {
        return null;
    }
    const [rest] = /^[\w$]*/.exec(doc.text.slice(offset))!;
    const span = {
        end: offset + rest.length,
        start: offset - typed[1].length,
    };
    return [...playedPictures(doc)].map(([picture, names]) =>
        pictureItem(doc, span, picture, names),
    );
}
