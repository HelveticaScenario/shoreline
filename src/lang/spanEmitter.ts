import {
    SpanMap,
    SpanMapFeature,
    SpanMapKind,
    type SpanMapSegment,
} from 'typescript-7/ast';
import { NAME_PART } from './nodeQueries';

export const SL_TRACK_FN = '__sl_track';
/** Takes the value of a bus or group track, for the checker. */
export const SL_MIXER_FN = '__sl_mixer';
/** Takes the value of a track that is a picture. */
export const SL_VIDEO_FN = '__sl_video';
/** Names the type of an inline binding's value, keeping literal types. */
export const SL_BIND_FN = '__sl_bind';
/** Evaluates a top-level binding or global call under its name for module IDs and patterns. */
export const SL_IN_FN = '__sl_in';
/** Names the binding whose modules the statements up to `__sl_leave()` build. */
export const SL_ENTER_FN = '__sl_enter';
export const SL_LEAVE_FN = '__sl_leave';
/** Starts the name of each type lowered code expects a `:=` value to have. */
export const SL_EXPECTED_TYPE = '__SlExpected';
/** The type of the name of each kind of track, whatever a patch declares. */
export const SL_TAP_TYPES = {
    bus: '__SlBusTap',
    /** Of a track that can still be a sound or a picture, as while it is typed. */
    either: '__SlEitherTap',
    group: '__SlGroupTap',
    track: '__SlTrackTap',
    video: '__SlVideoTrackTap',
} as const;
/** What a plain track's value is wanted as, where it is one of another kind. */
export const SL_UNMIXED_TYPE = '__SlUnmixed';
/** What a picture in the list of a plain track is wanted as. */
export const SL_LISTED_TYPE = '__SlListed';
/** What the value of a track that is a picture is wanted as. */
export const SL_PICTURE_TYPE = '__SlPicture';

const GENERATED_VALUE_NAME = /^__sl_/;
const GENERATED_NAME = /^__(?:sl_|Sl)/;
const TRACK_VALUE_NAME = /^__sl_t(\d+)$/;

/** What the generated names are to a patch. */
export const GENERATED_WORDS: ReadonlyMap<string, string> = new Map([
    [SL_TAP_TYPES.bus, 'BusTap'],
    [SL_TAP_TYPES.group, 'GroupTap'],
    [SL_TAP_TYPES.either, 'TrackTap'],
    [SL_TAP_TYPES.track, 'TrackTap'],
    [SL_TAP_TYPES.video, 'VideoTrackTap'],
    [SL_UNMIXED_TYPE, 'Collection'],
    [SL_LISTED_TYPE, 'Collection'],
    [SL_PICTURE_TYPE, 'VideoSignal'],
    [SL_BIND_FN, ':='],
    [SL_IN_FN, 'binding'],
    [SL_ENTER_FN, 'binding'],
    [SL_LEAVE_FN, 'binding'],
    [SL_MIXER_FN, 'track'],
    [SL_TRACK_FN, 'track'],
    [SL_VIDEO_FN, 'track'],
]);

/** Each name in a text that only lowered code has. */
export const GENERATED_NAMES = new RegExp(
    `(?<!${NAME_PART})__(?:sl_|Sl)${NAME_PART}*`,
    'gu',
);

/** The variable that lowered code puts the value of track `index` in. */
export function trackValueName(index: number): string {
    return `__sl_t${index}`;
}

/** The index of the track whose value is in the variable `name`, if any. */
export function trackOfValueName(name: string): number | null {
    const index = TRACK_VALUE_NAME.exec(name)?.[1];
    return index === undefined ? null : Number(index);
}

/** Whether lowered code can declare a value named `name`. */
export function isGeneratedValueName(name: string): boolean {
    return GENERATED_VALUE_NAME.test(name);
}

/** Whether lowered code can declare a value or a type named `name`. */
export function isGeneratedName(name: string): boolean {
    return GENERATED_NAME.test(name);
}

/**
 * Internal ambient declarations loaded by `shoreline-lsp`'s project alongside
 * `shoreline.d.ts`, kept out of user-facing docs and completions.
 */
export const SHORELINE_PRELUDE_DTS = `export {};
declare global {
    /**
     * A value that can be a bus, a group or a picture is a track's only where
     * the patch reads it as always one, and ${SL_MIXER_FN} or ${SL_VIDEO_FN}
     * takes it. A list is of sounds.
     * @internal
     */
    function ${SL_TRACK_FN}<T>(
        index: number,
        value: 0 extends 1 & T
            ? T
            : [
                    Extract<
                        T,
                        | Bus
                        | Group
                        | Track<Bus>
                        | Track<Group>
                        | ${SL_PICTURE_TYPE}
                    >,
                ] extends [never]
              ? [Extract<__SlItem<T>, ${SL_PICTURE_TYPE}>] extends [never]
                  ? T
                  : __SlSounds<T>
              : ${SL_UNMIXED_TYPE},
    ): T;
    /** @internal */
    function ${SL_MIXER_FN}<T>(index: number, value: T): T;
    /** @internal */
    function ${SL_VIDEO_FN}<T extends ${SL_PICTURE_TYPE}>(
        index: number,
        value: T,
    ): T;
    /** @internal */
    function ${SL_BIND_FN}<
        T extends
            string | number | boolean | bigint | symbol | null | undefined | object,
    >(value: T): T;
    /** @internal */
    function ${SL_BIND_FN}<T>(value: T): T;
    /** @internal */
    interface ${SL_UNMIXED_TYPE} extends Collection {}
    /** @internal */
    interface ${SL_LISTED_TYPE} extends Collection {}
    /**
     * What the lists in a value hold, or the value itself where it is no list.
     * @internal
     */
    type __SlItem<T> = 0 extends 1 & T
        ? never
        : T extends readonly (infer E)[]
          ? __SlItem<E>
          : T;
    /**
     * A list with each picture in it wanted as a sound.
     * @internal
     */
    type __SlSounds<T> = T extends ${SL_PICTURE_TYPE}
        ? ${SL_LISTED_TYPE}
        : T extends readonly unknown[]
          ? { [K in keyof T]: __SlSounds<T[K]> }
          : T;
    /** @internal */
    type ${SL_PICTURE_TYPE} = VideoGroup | VideoSignal | VideoTrack;
    /** @internal */
    type ${SL_TAP_TYPES.bus} = BusTap;
    /** @internal */
    type ${SL_TAP_TYPES.group} = GroupTap;
    /** @internal */
    type ${SL_TAP_TYPES.either} = TrackTap & VideoTrackTap;
    /** @internal */
    type ${SL_TAP_TYPES.track} = TrackTap;
    /** @internal */
    type ${SL_TAP_TYPES.video} = VideoTrackTap;
}
`;

/** What the checker answers at a `:=` name's generated declaration. */
export const LET_DECL_FEATURES =
    SpanMapFeature.Definition |
    SpanMapFeature.References |
    SpanMapFeature.DocumentHighlights |
    SpanMapFeature.Rename |
    SpanMapFeature.DocumentSymbols;

export class SpanEmitter {
    code = '';
    readonly segments: SpanMapSegment[] = [];

    constructor(readonly source: string) {}

    writeSynthetic(text: string): void {
        if (text.length > 0) {
            this.code += text;
        }
    }

    writeVerbatim(
        originalStart: number,
        originalEnd: number,
        features: SpanMapFeature = SpanMapFeature.All,
    ): void {
        if (originalEnd <= originalStart) {
            return;
        }
        const virtualStart = this.code.length;
        const slice = this.source.slice(originalStart, originalEnd);
        this.code += slice;
        const virtualEnd = this.code.length;
        const last = this.segments.at(-1);
        if (
            last &&
            last.kind === SpanMapKind.Verbatim &&
            last.features === features &&
            last.virtualEnd === virtualStart &&
            last.originalEnd === originalStart
        ) {
            this.segments[this.segments.length - 1] = {
                ...last,
                originalEnd,
                virtualEnd,
            };
        } else {
            this.segments.push({
                features,
                kind: SpanMapKind.Verbatim,
                originalEnd,
                originalStart,
                virtualEnd,
                virtualStart,
            });
        }
    }

    writeAtom(
        text: string,
        originalStart: number,
        originalEnd: number,
        features: SpanMapFeature,
    ): void {
        if (text.length === 0) {
            return;
        }
        const virtualStart = this.code.length;
        this.code += text;
        const virtualEnd = this.code.length;
        this.segments.push({
            features,
            kind: SpanMapKind.Atom,
            originalEnd,
            originalStart,
            virtualEnd,
            virtualStart,
        });
    }
}

/** A span map that can read the patch it maps from. */
export class PatchSpanMap extends SpanMap {
    constructor(
        segments: readonly SpanMapSegment[],
        readonly source: string,
    ) {
        super(segments);
    }
}

/** A name, or the `.` a member name goes after, up to the end of the text. */
const NAME_OR_DOT = new RegExp(String.raw`(?:${NAME_PART}|(?<!\.\.)\.)$`, 'u');

/**
 * Maps an original UTF-16 offset to the best virtual offset for `feature`.
 * Where generated text separates two segments that meet at the offset, the
 * name that ends there is meant, or else the text that starts there.
 */
export function projectOriginalPosition(
    spanMap: PatchSpanMap,
    originalOffset: number,
    feature: SpanMapFeature,
): number | null {
    const segments = spanMap.segments.filter(
        (seg) =>
            ((seg.features as number) & (feature as number)) ===
            (feature as number),
    );
    const following = segments.find(
        (seg) =>
            seg.originalStart <= originalOffset &&
            originalOffset < seg.originalEnd,
    );
    if (following && following.originalStart < originalOffset) {
        return following.kind === SpanMapKind.Verbatim
            ? following.virtualStart +
                  (originalOffset - following.originalStart)
            : following.virtualStart;
    }
    const ending = segments.find((seg) => seg.originalEnd === originalOffset);
    if (
        ending &&
        (!following ||
            NAME_OR_DOT.test(
                spanMap.source.slice(
                    Math.max(0, originalOffset - 3),
                    originalOffset,
                ),
            ))
    ) {
        return ending.virtualEnd;
    }
    return following?.virtualStart ?? null;
}
