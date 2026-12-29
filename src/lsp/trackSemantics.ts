import { SymbolFlags, TypeFlags, type Type } from 'typescript-7/async';
import {
    canBePicture,
    diagnostic,
    isPictureGroup,
    namedTracksIn,
    soundInPictureGroupMessage,
    trackKindOf,
    trackValueName,
    type ShorelineDiagnostic,
    type SourceSpan,
    type TrackKind,
    type TrackStatement,
} from '@shoreline/lang';
import type { CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { PICTURE_TYPE } from './pictureOptionMessages';
import { checkTrackOptions } from './trackOptionChecks';
import { isLibraryName } from './tscQuery';

export interface TrackChecks {
    diagnostics: ShorelineDiagnostic[];
    kinds: ReadonlyMap<string, TrackKind>;
}

/** The types the checker gives the names of tracks that are not plain ones. */
const TAP_KINDS: ReadonlyMap<string, TrackKind> = new Map([
    ['BusTap', 'bus'],
    ['GroupTap', 'group'],
]);

/** The types of the sounds that lists and objects can hold. */
const SOUND_TYPES: ReadonlySet<string> = new Set([
    'Collection',
    'CollectionWithRange',
]);

interface TrackFacts {
    kind: TrackKind;
    /** The value's type is a sound's. */
    isSound: boolean;
    isGlobalName: boolean;
}

/** What the checker knows of each track of a patch, in order. */
async function readTracks(
    context: CheckerContext,
    { scopes, validation }: OpenDocumentState,
    libPath: string,
): Promise<TrackFacts[]> {
    const { checker, sourceFile } = context;
    const typeOf = async (name: string): Promise<Type | undefined> => {
        const symbol = await checker.resolveName(name, SymbolFlags.Value, {
            document: sourceFile.fileName,
            position: sourceFile.end,
        });
        return symbol && checker.getTypeOfSymbol(symbol);
    };
    const kindOf = async (
        { body, name: { value: name } }: TrackStatement,
        index: number,
    ): Promise<Omit<TrackFacts, 'isGlobalName'>> => {
        if (trackKindOf(body, scopes) === 'video') {
            return { isSound: false, kind: 'video' };
        }
        const [value, tap] = await Promise.all([
            typeOf(trackValueName(index)),
            typeOf(name),
        ]);
        if (!value || value.flags & TypeFlags.AnyOrUnknown) {
            return { isSound: false, kind: 'unknown' };
        }
        const [valueType, valueSymbol, tapSymbol] = await Promise.all([
            checker.typeToString(value),
            value.getSymbol(),
            tap?.getSymbol(),
        ]);
        // How it is written does not tell that it is a picture, which tsc reports.
        if (PICTURE_TYPE.test(valueType)) {
            return { isSound: false, kind: 'video' };
        }
        return {
            isSound: SOUND_TYPES.has(valueSymbol?.name ?? ''),
            kind: TAP_KINDS.get(tapSymbol?.name ?? '') ?? 'track',
        };
    };
    return Promise.all(
        validation.validTracks.map(async (track, index) => {
            const [told, isGlobalName] = await Promise.all([
                kindOf(track, index),
                isLibraryName(context, track.name.value, libPath),
            ]);
            return { ...told, isGlobalName };
        }),
    );
}

/**
 * The kind of each track, by name. To the checker, the name of a picture that its
 * line does not tell is a sound's, and so is what is made from it. A track made from
 * one has the kind of that picture.
 */
function kindsOf(
    { scopes, validation }: OpenDocumentState,
    facts: readonly TrackFacts[],
): Map<string, TrackKind> {
    const tracks = validation.validTracks;
    const checked = new Map(
        tracks.map(({ name }, i) => [name.value, facts[i].kind]),
    );
    const kindOf = (track: TrackStatement): TrackKind => {
        const reached = new Set([track]);
        for (const { body, name } of reached) {
            const isTold =
                trackKindOf(body, scopes) !== null ||
                !canBePicture(body, scopes);
            if (isTold) {
                continue;
            }
            if (checked.get(name.value) === 'video') {
                return 'video';
            }
            namedTracksIn(body, scopes).forEach((one) => reached.add(one));
        }
        return checked.get(track.name.value)!;
    };
    return new Map(tracks.map((track) => [track.name.value, kindOf(track)]));
}

/** The errors in tracks that depend on the types of the patch. */
export async function checkTracks(
    context: CheckerContext,
    doc: OpenDocumentState,
    libPath: string,
): Promise<TrackChecks> {
    const tracks = doc.validation.validTracks;
    const facts = await readTracks(context, doc, libPath);
    const kinds = kindsOf(doc, facts);
    const diagnostics = await checkTrackOptions(context, doc, kinds);
    const report = (
        code: Parameters<typeof diagnostic>[0],
        at: SourceSpan,
        message: string,
    ): void => {
        diagnostics.push(diagnostic(code, at, message));
    };

    tracks.forEach((track, i) => {
        const { body, label: written, name: label, prefix, suffix } = track;
        const { parsed, raw } = written;
        const { value: name } = label;
        const { isGlobalName, isSound } = facts[i];
        const kind = kinds.get(name);
        if (isGlobalName) {
            report(
                'TAKEN_NAME',
                label,
                `${name} is already taken, so this track label cannot bind it`,
            );
        }
        if (parsed.state.solo && kind === 'bus') {
            report(
                'SOLOED_BUS',
                prefix,
                `${name} is a bus, and a bus cannot be soloed`,
            );
        }
        if (!suffix || parsed.group === null) {
            return;
        }
        const target = kinds.get(parsed.group);
        const into = doc.validation.validTrackByName.get(parsed.group);
        const intoPictures = !!into && isPictureGroup(into.body, doc.scopes);
        // The language itself reports a suffix of or naming a picture.
        if (kind === 'video' || (target === 'video' && !intoPictures)) {
            return;
        }
        if (kind === 'bus') {
            report(
                'GROUPED_BUS',
                suffix,
                `${name} is a bus, and a bus cannot play into a group`,
            );
        } else if (intoPictures) {
            // What is surely no picture as it is written, the language reports.
            if (isSound && canBePicture(body, doc.scopes)) {
                report(
                    'NOT_A_GROUP',
                    suffix,
                    soundInPictureGroupMessage(raw, parsed.group),
                );
            }
        } else if (target === 'bus' || target === 'track') {
            report(
                'NOT_A_GROUP',
                suffix,
                `${parsed.group} is not a group. A group is a track whose value is $group()`,
            );
        }
    });
    return { diagnostics, kinds };
}
