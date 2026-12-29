/**
 * Says what is wrong with an option of a picture's `.track()`, or with what
 * `$v.setMainOpacity` is given, as a run does.
 */
import {
    isSameSpan,
    nodesAt,
    NOT_A_BLEND_MESSAGE,
    NOT_A_MAIN_OPACITY_MESSAGE,
    notALevelMessage,
    pictureAsLevelMessage,
    propertyName,
    type SourceSpan,
} from '@shoreline/lang';
import type { OpenDocumentState } from './documentStore';
import { pictureLevelOf, videoLevel } from './pictureLevels';

/** One line of tsc's message: a `source` where a `target` is wanted. */
export interface Mismatch {
    source: string;
    target: string;
}

interface OptionMistake {
    message: string;
    span: SourceSpan;
}

/** The end of a message that says what a text may be a misspelling of. */
export const TEXT_SUGGESTION = / Did you mean '"(.*)"'\?$/;

/** A type that has, or can be, a picture. */
export const PICTURE_TYPE = /\bVideo(?:File|Group|Signal|Track|TrackTap)\b/;

/** For a text that tsc does not follow, such as one in an object in a const. */
const ANY_TEXT_AS_BLEND_MESSAGE = `${NOT_A_BLEND_MESSAGE}. The patch can't tell that this text is one of them: write it in the .track call, or put \`as const\` after it`;

/** `said`, with the text that tsc's `message` takes a wrong one for. */
export function withSuggestion(said: string, message: string): string {
    const meant = TEXT_SUGGESTION.exec(message)?.[1];
    return meant ? `${said}. Did you mean '${meant}'?` : said;
}

/** What giving a `source` as the `blend` of a picture says, for tsc's `message`. */
function blendMessage(source: string, message: string): string {
    return source === 'string'
        ? ANY_TEXT_AS_BLEND_MESSAGE
        : withSuggestion(NOT_A_BLEND_MESSAGE, message);
}

/** The name that `key` of an object, as it is written, gives when it is quoted. */
export function unquotedKey(key: string): string {
    return /^\[?(['"`])(.+)\1\]?$/.exec(key)?.[2] ?? key;
}

/** The option in an object whose value `message`, at `span`, is about. */
function optionAt(
    { parsed, text }: OpenDocumentState,
    message: string,
    span: SourceSpan,
): string | null {
    const inside = /Types of property '(.*)' are incompatible/.exec(message);
    if (inside) {
        return inside[1];
    }
    const option = nodesAt(parsed.program, span.start).findLast(
        (node) =>
            node.type === 'Property' &&
            // The span of a computed key has the brackets around it.
            (node.start === span.start ||
                [node.key, node.value].some((part) => isSameSpan(part, span))),
    );
    return option
        ? (propertyName(option) ??
              unquotedKey(text.slice(span.start, span.end)))
        : null;
}

/** Whether `span` is all that a call of `$v.setMainOpacity` is given. */
function isMainOpacity(
    { parsed, scopes }: OpenDocumentState,
    span: SourceSpan,
): boolean {
    return nodesAt(parsed.program, span.start).some(
        (node) =>
            isSameSpan(node, span) &&
            pictureLevelOf(node, scopes)?.mainOpacity === node,
    );
}

/**
 * The mistake in an option of a picture's `.track()`, or in what
 * `$v.setMainOpacity` is given, that tsc's `message`, at `span`, is about, or
 * null when the message is about something else.
 */
export function optionMistake(
    doc: OpenDocumentState,
    message: string,
    span: SourceSpan,
    mismatches: readonly Mismatch[],
): OptionMistake | null {
    const wrong = mismatches.find(
        ({ target }) => target === 'VideoBlend' || target === 'VideoLevel',
    );
    if (!wrong) {
        return null;
    }
    const { source, target } = wrong;
    const option = optionAt(doc, message, span);
    if (target === 'VideoBlend') {
        return option === 'blend'
            ? { message: blendMessage(source, message), span }
            : null;
    }
    const isMain = isMainOpacity(doc, span);
    const level = isMain ? 'opacity' : videoLevel(option);
    if (!level) {
        return null;
    }
    if (PICTURE_TYPE.test(source)) {
        return { message: pictureAsLevelMessage(level), span };
    }
    return {
        message: isMain ? NOT_A_MAIN_OPACITY_MESSAGE : notALevelMessage(level),
        span,
    };
}

/**
 * The mistake at `span`, when that is a part of what a picture is given as a
 * level. A level is one value, so all of it is wrong.
 */
export function levelPartMistake(
    { parsed, scopes }: OpenDocumentState,
    span: SourceSpan,
): OptionMistake | null {
    const path = nodesAt(parsed.program, span.start);
    const part = path.find((node) => isSameSpan(node, span));
    const keyed = path.find(
        (node) => node.type === 'Property' && node.key === part,
    );
    const value = keyed?.type === 'Property' ? keyed.value : part;
    const found = value && pictureLevelOf(value, scopes);
    if (!found?.isPart) {
        return null;
    }
    const { level, mainOpacity } = found;
    if (mainOpacity) {
        const { end, start } = mainOpacity;
        return { message: NOT_A_MAIN_OPACITY_MESSAGE, span: { end, start } };
    }
    const option = path.find((node) => propertyName(node) === level);
    return option?.type === 'Property'
        ? { message: notALevelMessage(level), span: option.key }
        : null;
}
