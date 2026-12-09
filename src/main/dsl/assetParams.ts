import type { AssetKind } from '../../shared/assetFiles';
import {
    ASSET_PARAM_KINDS,
    type AssetParamTypeName,
} from '../../shared/dsl/assetParamTypes';
import {
    isDx7VoiceRef,
    selectVoice,
    splitVoice,
    type SyxVoice,
} from '../../shared/dx7Voice';
import { assetPath } from './assetPath';

/** What the engine reports about a decoded WAV or media audio track. */
export interface LoadedWav {
    channels: number;
    frameCount: number;
    path: string;
    sampleRate: number;
    duration: number;
    bitDepth: number;
    pitch?: number | null;
    playback?: string | null;
    bpm?: number | null;
    beats?: number | null;
    timeSignature?: { num: number; den: number } | null;
    barCount?: number | null;
    loops: Array<{ loopType: string; start: number; end: number }>;
    cuePoints: Array<{ position: number; label: string }>;
    mtime: number;
}

/** The host calls that read a patch's files, synchronously. */
export interface AssetLoaders {
    /** Decodes a WAV file named by a workspace or builtin path. */
    wav: (path: string) => LoadedWav;
    /** The DX7 voices of a `.syx` file named by a workspace or builtin path. */
    syx: (path: string) => SyxVoice[];
    /**
     * Decodes the audio track of a workspace media file, or returns null when
     * it has none. The returned `path` names the decoded audio for a `Wav`.
     */
    mediaAudio: (path: string) => LoadedWav | null;
    /**
     * Traces the SVG file named by a workspace or builtin path into the
     * engine, building the tables for blended playback when `blend` is true.
     */
    drawing: (path: string, blend?: boolean) => LoadedDrawing;
}

/** What the engine reports about a traced SVG drawing. */
export interface LoadedDrawing {
    path: string;
    mtime: number;
    /** The drawing's width over its height. */
    aspect?: number;
}

/** Each loader's name in errors, and whether the engine keeps what it read. */
const LOADERS: Record<keyof AssetLoaders, { name: string; cached: boolean }> = {
    wav: { name: 'WAV', cached: true },
    syx: { name: '.syx', cached: false },
    mediaAudio: { name: 'media audio', cached: true },
    drawing: { name: 'drawing', cached: true },
};

/** Whether a second load of the same file is served from the engine's cache. */
export function loaderCaches(loader: keyof AssetLoaders): boolean {
    return LOADERS[loader].cached;
}

/** The error for a host that gives no `loader`, naming `fn`. */
export function loaderUnavailable(
    fn: string,
    loader: keyof AssetLoaders,
): Error {
    return new Error(`${fn}: ${LOADERS[loader].name} loading is not available`);
}

/** Runs the `loader` host call, or throws an error naming `fn`. */
export type LoadAsset = <K extends keyof AssetLoaders>(
    fn: string,
    loader: K,
    ...args: Parameters<AssetLoaders[K]>
) => ReturnType<AssetLoaders[K]>;

/** An asset param's value as the engine reads it. */
export interface ResolvedAsset {
    value: unknown;
    /** The width over height of the drawing the value names. */
    aspect?: number;
}

/** How a param of one schema type goes from what a patch writes to what the engine reads. */
interface AssetParamType<K extends AssetKind & keyof AssetLoaders> {
    /** Whether a value is already the engine's value, so it passes through. */
    isResolved?: (value: unknown) => boolean;
    /**
     * The engine's value for `value` as written; `rooted` checks and returns a
     * path of this kind, `load` reads the file at a checked path, and
     * `params` holds the module's other params.
     */
    resolve: (
        fn: string,
        value: unknown,
        rooted: (path: unknown) => string,
        load: (
            ...args: Parameters<AssetLoaders[K]>
        ) => ReturnType<AssetLoaders[K]>,
        params: Readonly<Record<string, unknown>>,
    ) => ResolvedAsset;
}

/** An asset param type whose resolver checks and loads paths of its own kind. */
interface AssetParam {
    /**
     * The engine's value for `value`, which passes through when already
     * resolved; `params` holds the module's other params, and errors name `fn`.
     */
    resolve: (
        fn: string,
        value: unknown,
        load: LoadAsset,
        params: Readonly<Record<string, unknown>>,
    ) => ResolvedAsset;
}

/**
 * The param type that resolves through `type`, whose files are of `kind`,
 * which is also the loader that reads them.
 */
function assetParam<K extends AssetKind & keyof AssetLoaders>(
    kind: K,
    type: AssetParamType<K>,
): AssetParam {
    return {
        resolve: (fn, value, load, params) =>
            type.isResolved?.(value)
                ? { value }
                : type.resolve(
                      fn,
                      value,
                      (path) => assetPath(fn, path, kind),
                      (...args) => load(fn, kind, ...args),
                      params,
                  ),
    };
}

/** The `wav` param value that refers to decoded audio held by the engine. */
export function wavRef(info: LoadedWav) {
    return {
        type: 'wav_ref' as const,
        path: info.path,
        channels: info.channels,
        mtime: info.mtime,
    };
}

/** A `wav` param value already resolved to the engine's reference. */
export function isWavRef(value: unknown): value is ReturnType<typeof wavRef> {
    return (
        typeof value === 'object' &&
        value !== null &&
        'type' in value &&
        value.type === 'wav_ref'
    );
}

/**
 * Every asset param type, by schema type name. A new type is a Rust param
 * type, its file kind in `ASSET_PARAM_KINDS`, and an entry here.
 */
export const ASSET_PARAM_TYPES: Record<AssetParamTypeName, AssetParam> = {
    Wav: assetParam(ASSET_PARAM_KINDS.Wav, {
        isResolved: isWavRef,
        // The reference carries the file's lane count, so the file loads
        // while the patch runs.
        resolve: (_fn, value, rooted, load) => ({
            value: wavRef(load(rooted(value))),
        }),
    }),
    Dx7Voice: assetParam(ASSET_PARAM_KINDS.Dx7Voice, {
        isResolved: isDx7VoiceRef,
        resolve: (fn, value, rooted, load) => {
            const { path, voice } =
                typeof value === 'string'
                    ? splitVoice(value)
                    : { path: value, voice: null };
            const checked = rooted(path);
            return { value: selectVoice(fn, checked, voice, load(checked)) };
        },
    }),
    Drawing: assetParam(ASSET_PARAM_KINDS.Drawing, {
        resolve: (_fn, value, rooted, load, params) => {
            const info = load(rooted(value), params.blend === true);
            return {
                aspect: info.aspect,
                value: {
                    mtime: info.mtime,
                    path: info.path,
                    type: 'drawing_ref' as const,
                },
            };
        },
    }),
};
