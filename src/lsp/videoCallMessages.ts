/** Says what is wrong with what some `$v` functions are given, as a run does. */
import {
    callArguments,
    containsSpan,
    GROUP_FUNCTION_GIVES_NO_PICTURE_MESSAGE,
    isFunction,
    isSameSpan,
    MAIN_FUNCTION_GIVES_NO_PICTURE_MESSAGE,
    NO_PICTURE_NUMBER_MESSAGE,
    nodesAt,
    NOT_A_GROUP_FUNCTION_MESSAGE,
    NOT_A_MAIN_FUNCTION_MESSAGE,
    NOT_AN_EDGE_MESSAGE,
    pictureNumberMessage,
    resultsOf,
    returnedValues,
    unwrapExpression,
    type ShorelineNode,
    type SourceSpan,
} from '@shoreline/lang';
import { FRAME_EDGES, MAX_PICTURE } from '../shared/video/videoMix';
import type { OpenDocumentState } from './documentStore';
import { type Mismatch, withSuggestion } from './pictureOptionMessages';
import { isVideoCall } from './videoCalls';

/** The numbers that `$v.src` takes, as tsc writes their type. */
const PICTURE_NUMBERS = Array.from(
    { length: MAX_PICTURE + 1 },
    (_, picture) => picture,
).join(' | ');

/** What the functions of `$v` that take a function of a picture say of a wrong one. */
const TAKES_FUNCTION = [
    {
        name: 'group',
        noFunction: NOT_A_GROUP_FUNCTION_MESSAGE,
        noPicture: GROUP_FUNCTION_GIVES_NO_PICTURE_MESSAGE,
    },
    {
        name: 'setEndOfChainCb',
        noFunction: NOT_A_MAIN_FUNCTION_MESSAGE,
        noPicture: MAIN_FUNCTION_GIVES_NO_PICTURE_MESSAGE,
    },
];

/** Whether `target`, a type as tsc writes it, is the edges that `$v.src` knows. */
const isEdges = (target: string) =>
    FRAME_EDGES.every((edge) => target.includes(`"${edge}"`));

/** The argument `index` around `span` of the innermost call of `$v.<name>` with one. */
function givenTo(
    { parsed, scopes }: OpenDocumentState,
    name: string,
    index: number,
    span: SourceSpan,
): ShorelineNode | undefined {
    return nodesAt(parsed.program, span.start)
        .filter((node) => isVideoCall(node, name, scopes))
        .map((call) => callArguments(call)[index])
        .findLast((given) => given && containsSpan(given, span));
}

/** Whether `span` has all of a value that `given`, a function, returns. */
function isReturned(given: ShorelineNode, span: SourceSpan): boolean {
    const fn = unwrapExpression(given);
    return (
        isFunction(fn) &&
        returnedValues(fn)
            .flatMap((value) => [value, ...resultsOf(value)])
            .some((value) => containsSpan(span, value))
    );
}

/**
 * The mistake in what `$v.src`, `$v.group` or `$v.setEndOfChainCb` is given that
 * tsc's `message`, at `span`, is about, or null when it is about something else.
 * `mismatches` are the types it names.
 */
export function videoCallMistake(
    doc: OpenDocumentState,
    message: string,
    span: SourceSpan,
    mismatches: readonly Mismatch[],
): { isVague?: boolean; message: string } | null {
    const [whole] = mismatches;
    if (!whole) {
        return null;
    }
    if (whole.target === PICTURE_NUMBERS) {
        return {
            message: Number.isNaN(Number(whole.source))
                ? NO_PICTURE_NUMBER_MESSAGE
                : pictureNumberMessage(whole.source),
        };
    }
    if (
        mismatches.some(({ target }) => isEdges(target)) &&
        givenTo(doc, 'src', 1, span)
    ) {
        return { message: withSuggestion(NOT_AN_EDGE_MESSAGE, message) };
    }
    for (const { name, noFunction, noPicture } of TAKES_FUNCTION) {
        const given = givenTo(doc, name, 0, span);
        const isGiven = !!given && isSameSpan(given, span);
        if (
            given &&
            mismatches.some(({ target }) => target === 'VideoSignal') &&
            (isGiven || isReturned(given, span))
        ) {
            // An error inside the function can be why, and says more.
            return { isVague: true, message: noPicture };
        }
        if (isGiven && !whole.source.includes('=>')) {
            return { message: noFunction };
        }
    }
    return null;
}
