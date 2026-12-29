import {
    SymbolFlags,
    TypeFlags,
    type Symbol as TscSymbol,
    type Type,
} from 'typescript-7/async';
import {
    callArguments,
    diagnostic,
    isInlineBindingExpression,
    NOT_TRACK_OPTIONS_MESSAGE,
    propertiesOf,
    trackCallOf,
    trackOptionMessage,
    type ShorelineDiagnostic,
    type ShorelineNode,
    type TrackKind,
} from '@shoreline/lang';
import { TRACK_OPTIONS, VIDEO_TRACK_OPTIONS } from '../shared/dsl/trackOptions';
import type { CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { RemoteNodes } from './remoteNodes';

const OPTIONS_OF = {
    picture: new Set(VIDEO_TRACK_OPTIONS.map(({ name }) => name)),
    sound: new Set(TRACK_OPTIONS.map(({ name }) => name)),
};

/** What an instance of a class takes from its class, which a run does not see. */
const CLASS_MEMBERS = SymbolFlags.Method | SymbolFlags.Accessor;

/** How tsc's name for a `#private` member of a class starts. */
const PRIVATE_NAME = '__#';

/** The types a run refuses as options, where a missing value is none given. */
const PLAIN_VALUES =
    TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BooleanLike;

/** What `.track()` is given, but for the options written out in the call. */
interface GivenOptions {
    node: ShorelineNode;
    on: keyof typeof OPTIONS_OF;
    /** The options are spread among those written out. */
    isSpread: boolean;
}

function givenTo(body: ShorelineNode, on: GivenOptions['on']): GivenOptions[] {
    const call = trackCallOf(body)?.node;
    let given = call && callArguments(call)[0];
    while (given && isInlineBindingExpression(given)) {
        given = given.right;
    }
    if (!given || given.type === 'SpreadElement') {
        return [];
    }
    return given.type === 'ObjectExpression'
        ? propertiesOf(given).flatMap((part) =>
              part.type === 'SpreadElement'
                  ? [{ isSpread: true, node: part.argument, on }]
                  : [],
          )
        : [{ isSpread: false, node: given, on }];
}

/**
 * The errors in what the `.track()` of each track is given by another name.
 * tsc reports an option that a track lacks only where it is written out, so
 * these are read from the type of the value.
 */
export async function checkTrackOptions(
    context: CheckerContext,
    { validation }: OpenDocumentState,
    kinds: ReadonlyMap<string, TrackKind>,
): Promise<ShorelineDiagnostic[]> {
    const all = validation.validTracks.flatMap(({ body, name }) => {
        const kind = kinds.get(name.value) ?? 'unknown';
        return kind === 'unknown'
            ? []
            : givenTo(body, kind === 'video' ? 'picture' : 'sound');
    });
    if (all.length === 0) {
        return [];
    }
    const nodes = new RemoteNodes(context);
    const isFromPatch = ({ declarations }: TscSymbol): boolean =>
        declarations.some(({ path }) => path === context.sourceFile.path);
    /** Whether a run refuses an object of `type`, whatever is in it: a list, a
     *  function, or a value of the DSL, such as a signal. */
    const isRefused = async (type: Type): Promise<boolean> => {
        const [symbol, track, isArray, calls, constructs] = await Promise.all([
            type.getSymbol(),
            type.getProperty('track'),
            context.checker.isArrayType(type),
            type.getCallSignatures(),
            type.getConstructSignatures(),
        ]);
        return (
            isArray ||
            type.isTupleType() ||
            calls.length + constructs.length > 0 ||
            (track !== undefined && !isFromPatch(track)) ||
            (symbol !== undefined &&
                (symbol.flags & SymbolFlags.Class) !== 0 &&
                !isFromPatch(symbol))
        );
    };
    /** The names that an object of `type` surely has of its own. */
    const ownNames = async (type: Type): Promise<string[]> => {
        const [symbol, properties] = await Promise.all([
            type.getSymbol(),
            type.getProperties(),
        ]);
        const inherited =
            (symbol?.flags ?? 0) & SymbolFlags.Class ? CLASS_MEMBERS : 0;
        return properties
            .filter(
                (property) =>
                    !(property.flags & (SymbolFlags.Optional | inherited)) &&
                    !property.name.startsWith(PRIVATE_NAME) &&
                    // The members that every object has are the library's.
                    (property.declarations.length === 0 ||
                        isFromPatch(property)),
            )
            .map(({ name }) => name);
    };
    const wrongIn = async ({
        isSpread,
        node,
        on,
    }: GivenOptions): Promise<ShorelineDiagnostic[]> => {
        const remote = nodes.of(node);
        const type =
            remote && (await context.checker.getTypeAtLocation(remote));
        // An alternative of a union may be the one that is not given.
        if (!type || type.isUnionType()) {
            return [];
        }
        if (
            type.flags & PLAIN_VALUES ||
            (type.flags & TypeFlags.Object && (await isRefused(type)))
        ) {
            return isSpread
                ? []
                : [diagnostic('TRACK_CALL', node, NOT_TRACK_OPTIONS_MESSAGE)];
        }
        const unknown = (await ownNames(type)).find(
            (name) => !OPTIONS_OF[on].has(name),
        );
        return unknown === undefined
            ? []
            : [diagnostic('TRACK_CALL', node, trackOptionMessage(unknown, on))];
    };
    return (await Promise.all(all.map(wrongIn))).flat();
}
