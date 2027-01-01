import type { VideoMixerSpec } from '@modular/core';
import {
    type PatchLocation,
    slotKeyOf,
    type TrackLabel,
    unplayedPictureMessage,
} from '@shoreline/lang';
import {
    MAX_SCOPE_TRACES,
    MAX_VIDEO_TAPS,
    SCOPE_SETTING_RANGES,
    sameSource,
    type VideoGraph,
    type VideoHistory,
    VIDEO_HISTORY_LEN,
    type VideoNode,
    type VideoPass,
    type VideoPlayhead,
    type VideoPreviewSite,
    type VideoScope,
    type VideoResource,
    type VideoSetting,
    type VideoSourceDef,
    type VideoUniform,
    type VideoValue,
} from '../../../shared/video/videoGraph';
import {
    VIDEO_MAIN_KEY,
    type VideoStripDef,
} from '../../../shared/video/videoMix';
import { lineSuffix } from '../captureSourceLocation';
import {
    BaseCollection,
    Collection,
    type CollectionWithRange,
    isSignalValue,
    ModuleOutput,
} from '../GraphBuilder';
import { VideoOutput, type VideoOps } from './VideoOutput';
import { colorMethods } from './videoColor';
import { filterMethods } from './videoFilters';
import { generatorMethods } from './videoGenerators';
import { processedMix } from './processedMix';
import { VideoGroup } from './VideoGroup';
import { VideoMain } from './videoMain';
import { mathMethods } from './videoMath';
import { memoryMethods } from './videoMemory';
import { modulatorMethods } from './videoModulators';
import { mapPass, planPasses, type VideoPreviewRequest } from './videoPasses';
import { sourceMethods } from './videoSources';
import { VideoTracks } from './videoTracks';
import { VideoTrack } from './VideoTrack';
import { videoTrackOptions } from './videoTrackOptions';
import { VideoTrackTap } from './VideoTrackTap';
import { warpMethods } from './videoWarps';
import {
    describe,
    fitOf,
    type AudioSignal,
    type StoredDelay,
    type VideoInputs,
    type VideoNodeExtra,
    type VideoAudioConfig,
    type VideoAudioPlayback,
    type VideoCore,
    type VideoCvConfig,
    type VideoGraphHost,
    type VideoPreviewConfig,
    type VideoScopeConfig,
    type VideoSource,
} from './videoBuilderTypes';

/** `Omit` applied to each member of a union. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
    ? Omit<T, K>
    : never;

const PREVIEW_VIEWS: readonly string[] = ['image', 'waveform', 'vectorscope'];

/**
 * Collects `$v.*` calls into a {@link VideoGraph}. The functions that only
 * build nodes live in the `video*.ts` files beside it and are mixed in; this
 * class holds the graph state and the functions that touch it.
 */
// The mixed-in groups are typed by merging their return types into the class.
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface VideoGraphBuilder
    extends
        ReturnType<typeof generatorMethods>,
        ReturnType<typeof mathMethods>,
        ReturnType<typeof memoryMethods>,
        ReturnType<typeof colorMethods>,
        ReturnType<typeof filterMethods>,
        ReturnType<typeof modulatorMethods>,
        ReturnType<typeof sourceMethods>,
        ReturnType<typeof warpMethods> {}

export class VideoGraphBuilder implements VideoCore {
    private nodes: VideoNode[] = [];
    private readonly tracks = new VideoTracks((level, signal) =>
        this.bindSignal('.track', level, signal),
    );
    private readonly main = new VideoMain((signal) =>
        this.bindSignal('$v.setMainOpacity', 'opacity', signal),
    );
    /** The number of each finished picture read, and where it is read first. */
    private readonly pictureReads = new Map<
        number,
        PatchLocation | undefined
    >();
    /** What the name of each track read so far gives. */
    private readonly trackTaps = new Map<string, VideoTrackTap>();
    private uniforms: VideoUniform[] = [];
    private previews: VideoPreviewRequest[] = [];
    private previewSites: VideoPreviewSite[] = [];
    private cvCount = 0;
    private groupCount = 0;
    /** Whether `build` has read what the patch asks for, so more would be lost. */
    private isBuilt = false;
    /** The engine tap of each audio signal already published, by signal identity. */
    private tapIndexes = new Map<string, number>();
    private histories: VideoHistory[] = [];
    private sources: VideoSourceDef[] = [];
    private playheads: VideoPlayhead[] = [];
    /** The playhead signal already made for each video source index. */
    private playheadSignals = new Map<number, Collection>();
    /** The sounds read from playlists, by the playlist's index in `sources`. */
    private playlistSounds: { source: number; sound: Collection }[] = [];
    private scopes: VideoScope[] = [];
    /** Each frame delay written, by key, in call order. */
    private delays = new Map<string, StoredDelay>();
    /** How many calls each kind and binding have had, for {@link callKey}. */
    private callCounts = new Map<string, number>();
    /**
     * What each tap carries, published once `build` knows which taps are
     * live: an audio signal, or one side of a lane, whose `$left` or
     * `$right` module is made only then, under the top-level binding captured when
     * the tap was added.
     */
    private tapSignals: {
        source: AudioSignal | LaneSide;
        runInBinding: <T>(fn: () => T) => T;
    }[] = [];

    constructor(private readonly host: VideoGraphHost) {
        Object.assign(
            this,
            generatorMethods(this),
            mathMethods(this),
            memoryMethods(this),
            colorMethods(this),
            filterMethods(this),
            modulatorMethods(this),
            sourceMethods(this),
            warpMethods(this),
        );
    }

    readonly time = this.signal({ kind: 'time' });

    /** A video signal whose chain methods call this builder's functions. */
    private signal(value: VideoValue): VideoOutput {
        return new VideoOutput(value, this as unknown as VideoOps);
    }

    /**
     * Binds an audio signal to a uniform slot: a slider or button by its
     * backing module, anything else through an engine tap, which sums the
     * lanes of a signal that has several. Each source gets one slot however
     * often it is used.
     */
    private bindSignal(
        fn: string,
        name: string,
        signal: AudioSignal,
    ): VideoSetting {
        const output = signal.length === 1 ? signal.items[0] : undefined;
        const control =
            output !== undefined
                ? this.host.controlValue(output.moduleId)
                : undefined;
        if (output !== undefined && control !== undefined) {
            return this.uniformSlot(
                (u) => u.kind === 'control' && u.moduleId === output.moduleId,
                { kind: 'control', moduleId: output.moduleId, value: control },
            );
        }
        const tap = this.tapFor(fn, name, signal);
        return this.uniformSlot((u) => u.kind === 'tap' && u.tap === tap, {
            kind: 'tap',
            tap,
            value: 0,
        });
    }

    /** The slot of the uniform `matches` finds, adding `binding` when there is none. */
    private uniformSlot(
        matches: (u: VideoUniform) => boolean,
        binding: DistributiveOmit<VideoUniform, 'slot'>,
    ): VideoSetting {
        let uniform = this.uniforms.find(matches);
        if (uniform === undefined) {
            uniform = {
                ...binding,
                slot: this.uniforms.length,
            } as VideoUniform;
            this.uniforms.push(uniform);
        }
        return { kind: 'uniform', slot: uniform.slot };
    }

    /** The engine tap carrying `signal`, summed to one lane, adding it on first use. */
    private tapFor(fn: string, name: string, signal: AudioSignal): number {
        if (signal.length === 0) {
            throw new Error(`${fn}: ${name} has no lanes`);
        }
        const key = signal.items.map(laneKey).join('\n');
        return this.addTap(fn, name, key, signal);
    }

    /** The engine tap carrying one side of `lane`, adding it on first use. */
    private sideTapFor(
        fn: string,
        name: string,
        lane: ModuleOutput,
        side: LaneSide['side'],
    ): number {
        return this.addTap(fn, name, `${side}\0${laneKey(lane)}`, {
            lane,
            side,
        });
    }

    private addTap(
        fn: string,
        name: string,
        key: string,
        source: AudioSignal | LaneSide,
    ): number {
        const known = this.tapIndexes.get(key);
        if (known !== undefined) return known;
        if (this.tapSignals.length >= MAX_VIDEO_TAPS) {
            throw new Error(
                `${fn}: ${name} would be signal ${MAX_VIDEO_TAPS + 1}; a patch can read at most ${MAX_VIDEO_TAPS} audio signals into video`,
            );
        }
        const tap =
            this.tapSignals.push({
                runInBinding: this.captureBinding(),
                source,
            }) - 1;
        this.tapIndexes.set(key, tap);
        return tap;
    }

    value(fn: string, name: string, v: unknown): VideoValue {
        if (typeof v === 'number') {
            // The shader holds constants as f32, whose range ends near 3.4e38.
            if (!Number.isFinite(Math.fround(v))) {
                throw new Error(
                    `${fn}: ${name} must be a finite number within ±3.4e38, got ${v}`,
                );
            }
            return { kind: 'const', value: v };
        }
        if (v instanceof VideoOutput) return v.value;
        if (v instanceof BaseCollection) {
            return this.bindSignal(fn, name, v);
        }
        throw new Error(
            `${fn}: ${name} must be a number, a video signal or an audio signal, got ${describe(v)}`,
        );
    }

    values(fn: string, values: Record<string, unknown>): VideoInputs {
        const inputs: VideoInputs = {};
        for (const [name, v] of Object.entries(values)) {
            inputs[name] = this.value(fn, name, v);
        }
        return inputs;
    }

    addNode(
        kind: string,
        inputs: VideoInputs,
        extra?: VideoNodeExtra,
    ): VideoOutput {
        const id = `${kind}_${this.nodes.length}`;
        this.nodes.push({ id, kind, inputs, ...extra });
        return this.signal({ kind: 'node', id });
    }

    /**
     * The recent audio-rate samples of an audio signal laid along `position`,
     * oldest at 0 and newest at 1, in volts.
     */
    fromAudio = (
        signal: AudioSignal,
        position: VideoSource = this.ramp('horizontal'),
        config?: VideoAudioConfig,
    ): VideoOutput => {
        if (!(signal instanceof BaseCollection)) {
            throw new Error(
                `$v.fromAudio: signal must be an audio signal, got ${describe(signal)}`,
            );
        }
        const samples = config?.samples ?? 512;
        if (
            !Number.isInteger(samples) ||
            samples < 2 ||
            samples > VIDEO_HISTORY_LEN
        ) {
            throw new Error(
                `$v.fromAudio: samples must be an integer from 2 to ${VIDEO_HISTORY_LEN}, got ${samples}`,
            );
        }
        const trigger = config?.trigger ?? true;
        const tap = this.tapFor('$v.fromAudio', 'signal', signal);
        const row = this.historyRow({ samples, tap, trigger });
        return this.addNode(
            'audioHistory',
            {
                position: this.value('$v.fromAudio', 'position', position),
                samples: { kind: 'const', value: samples },
            },
            { resource: { kind: 'history', row } },
        );
    };

    /** The row of audio history showing `history`, adding it on first use. */
    private historyRow(history: VideoHistory): number {
        const known = this.histories.findIndex(
            (h) =>
                h.tap === history.tap &&
                h.samples === history.samples &&
                h.trigger === history.trigger,
        );
        if (known >= 0) return known;
        return this.histories.push(history) - 1;
    }

    /**
     * An XY scope of a stereo signal: each lane's left side moves the beam
     * across the frame and its right side up it, one trace per lane. The
     * beam is white on a transparent background, its opacity its brightness.
     */
    scopeXY = (signal: unknown, config?: VideoScopeConfig): VideoOutput => {
        const fn = '$v.scopeXY';
        if (isSignalValue(config)) {
            throw new Error(
                `${fn}: takes one stereo signal whose left side is x and right side is y; join two signals with $stereo(x, y)`,
            );
        }
        const lanes = this.lanesOf(fn, 'signal', signal);
        if (lanes.length === 0) {
            throw new Error(`${fn}: signal has no lanes`);
        }
        if (lanes.length > MAX_SCOPE_TRACES) {
            throw new Error(
                `${fn}: ${lanes.length} traces requested; a scope draws at most ${MAX_SCOPE_TRACES}`,
            );
        }
        const samples = config?.samples ?? 2048;
        if (
            !Number.isInteger(samples) ||
            samples < 2 ||
            samples > VIDEO_HISTORY_LEN
        ) {
            throw new Error(
                `${fn}: samples must be an integer from 2 to ${VIDEO_HISTORY_LEN}, got ${describe(samples)}`,
            );
        }
        const row = (tap: number) =>
            this.historyRow({ samples, tap, trigger: false });
        // A mono lane is both sides at once, so one tap draws both axes.
        const traces = lanes.map((lane) => {
            if (this.host.channelsOf(lane) === 'mono') {
                const both = row(
                    this.tapFor(fn, 'signal', new Collection(lane)),
                );
                return { x: both, y: both };
            }
            return {
                x: row(this.sideTapFor(fn, 'signal', lane, 'left')),
                y: row(this.sideTapFor(fn, 'signal', lane, 'right')),
            };
        });
        const setting = (
            name: keyof typeof SCOPE_SETTING_RANGES,
        ): VideoSetting => {
            const range = SCOPE_SETTING_RANGES[name];
            const given = config?.[name];
            if (given === undefined || typeof given === 'number') {
                return {
                    kind: 'const',
                    value: boundedNumber(
                        fn,
                        name,
                        given,
                        range.default,
                        range.min,
                        range.max,
                    ),
                };
            }
            const value = this.value(fn, name, given);
            if (value.kind !== 'uniform') {
                throw new Error(
                    `${fn}: ${name} takes a number, a slider or an audio signal, not a video signal: the beam has one ${name} for the whole frame`,
                );
            }
            return value;
        };
        const laneBounds = lanes.map((lane) => this.host.drawingBoundsOf(lane));
        const allDrawings = laneBounds.every((b) => b !== undefined);
        let halfX = 0;
        let halfY = 0;
        for (const bounds of laneBounds) {
            const [hx, hy] = bounds ?? [5, 5];
            if (hx > halfX) halfX = hx;
            if (hy > halfY) halfY = hy;
        }
        const defaultXRange: [number, number] = [-halfX, halfX];
        const defaultYRange: [number, number] = [-halfY, halfY];
        const fit = fitOf(fn, config?.fit, allDrawings ? 'cover' : 'stretch');
        const scope = this.scopes.push({
            fit,
            intensity: setting('intensity'),
            key: this.callKey('scope'),
            lineWidth: setting('lineWidth'),
            persistence: setting('persistence'),
            samples,
            traces,
            upsample: config?.upsample ?? false,
            xRange: voltRange(fn, 'xRange', config?.xRange, defaultXRange),
            yRange: voltRange(fn, 'yRange', config?.yRange, defaultYRange),
        });
        return this.addNode(
            'scopeXY',
            {},
            { resource: { kind: 'scope', index: scope - 1 } },
        );
    };

    /**
     * Every lane of an audio signal or array of them, in order. A
     * number or note string is a constant signal.
     */
    private lanesOf(fn: string, name: string, value: unknown): ModuleOutput[] {
        if (Array.isArray(value)) {
            return value.flatMap((v: unknown) => this.lanesOf(fn, name, v));
        }
        const signal =
            typeof value === 'number' || typeof value === 'string'
                ? this.host.constantSignal(value)
                : value;
        if (signal instanceof BaseCollection) {
            if (signal.length === 0) {
                throw new Error(`${fn}: ${name} has no lanes`);
            }
            return signal.items;
        }
        throw new Error(
            `${fn}: ${name} must be an audio signal, a number or an array of them, got ${describe(value)}`,
        );
    }

    sourceIndex(def: VideoSourceDef): number {
        const known = this.sources.findIndex((s) => sameSource(s, def));
        if (known >= 0) return known;
        this.sources.push(def);
        return this.sources.length - 1;
    }

    mediaExists(path: string): boolean {
        return this.host.mediaExists?.(path) ?? true;
    }

    mediaAudio(
        fn: string,
        paths: readonly string[],
        playback: VideoAudioPlayback,
    ): Collection {
        return this.host.mediaAudio(fn, paths, playback);
    }

    notePlaylistSound(source: number, sound: Collection): void {
        this.playlistSounds.push({ source, sound });
    }

    callKey(kind: 'delay' | 'scope'): string {
        const binding = slotKeyOf(this.host.bindingName() ?? '');
        const counted = `${kind}\0${binding}`;
        const nth = (this.callCounts.get(counted) ?? 0) + 1;
        this.callCounts.set(counted, nth);
        return `${binding}/${nth}`;
    }

    storeDelay(key: string, input: VideoValue): void {
        this.delays.set(key, {
            input,
            sourceLocation: this.host.sourceLocation(),
        });
    }

    notePictureRead(picture: number): void {
        if (!this.pictureReads.has(picture)) {
            this.pictureReads.set(picture, this.host.sourceLocation());
        }
    }

    captureBinding(): <T>(fn: () => T) => T {
        return this.host.captureBinding?.() ?? ((fn) => fn());
    }

    videoPlayhead(source: number, initialValue: number): Collection {
        const known = this.playheadSignals.get(source);
        if (known !== undefined) return known;
        this.checkNotBuilt(
            '_playhead',
            ' Read it into a const above the callback, and use the const there.',
        );
        const id = `__videoPlayhead_${this.playheads.length}`;
        const signal = this.host.playheadSignal(id, initialValue);
        this.playheads.push({ id, source });
        this.playheadSignals.set(source, signal);
        return signal;
    }

    /** One channel of a signal, or its brightness, as a gray signal. */
    channel = (
        input: VideoSource,
        which: 'r' | 'g' | 'b' | 'a' | 'luma' = 'luma',
    ): VideoOutput =>
        this.addNode(
            'channel',
            { input: this.value('$v.channel', 'input', input) },
            { params: { channel: which } },
        );

    /**
     * Reorders the channels of a signal: `pattern` names, for red, green and
     * blue in turn, the channel of `input` that supplies it, so `'gbr'` makes
     * red from green, green from blue and blue from red, and `'aaa'` shows the
     * alpha. The alpha is kept.
     */
    swiz = (input: VideoSource, pattern: string): VideoOutput => {
        if (typeof pattern !== 'string' || !/^[rgba]{3}$/.test(pattern)) {
            throw new Error(
                `$v.swiz: pattern must be three of r, g, b and a such as 'rrr' or 'gbr', got ${describe(pattern)}`,
            );
        }
        return this.addNode(
            'swizzle',
            { input: this.value('$v.swiz', 'input', input) },
            { params: { pattern } },
        );
    };

    /**
     * Shows `signal` in the editor beside this call and returns it unchanged,
     * so a preview can sit inside an expression.
     */
    preview = (
        signal: VideoOutput,
        config?: VideoPreviewConfig,
    ): VideoOutput => {
        this.checkNotBuilt('$v.preview');
        if (!(signal instanceof VideoOutput)) {
            throw new Error(
                `$v.preview: signal must be a video signal, got ${describe(signal)}`,
            );
        }
        const view = config?.view ?? 'image';
        if (!PREVIEW_VIEWS.includes(view)) {
            throw new Error(
                `$v.preview: view must be one of ${PREVIEW_VIEWS.join(', ')}, got "${view}"`,
            );
        }
        this.previewSites.push({
            index: this.previews.length,
            sourceLocation: this.host.sourceLocation(),
            view,
        });
        this.previews.push({
            binding: this.host.bindingName(),
            value: signal.value,
        });
        return signal;
    };

    /**
     * Averages a region of `signal` each frame into an audio control signal
     * between 0 and 1. A color contributes its brightness.
     */
    toCV = (
        signal: VideoOutput,
        config?: VideoCvConfig,
    ): CollectionWithRange => {
        this.checkNotBuilt('$v.toCV');
        if (!(signal instanceof VideoOutput)) {
            throw new Error(
                `$v.toCV: signal must be a video signal, got ${describe(signal)}`,
            );
        }
        const x = config?.x ?? 0.5;
        const y = config?.y ?? 0.5;
        const size = config?.size ?? 0.5;
        for (const [name, value] of [
            ['x', x],
            ['y', y],
            ['size', size],
        ] as const) {
            if (typeof value !== 'number' || !Number.isFinite(value)) {
                throw new Error(
                    `$v.toCV: ${name} must be a finite number, got ${value}`,
                );
            }
        }
        if (size <= 0) {
            throw new Error(
                `$v.toCV: size must be greater than 0, got ${size}`,
            );
        }
        const id = `__videoCV_${this.cvCount++}`;
        this.previews.push({
            binding: this.host.bindingName(),
            cv: { id, size, x, y },
            value: signal.value,
        });
        return this.host.cvSignal(id);
    };

    /**
     * Throws once the pictures are built, which is before the function given to
     * `$setEndOfChainCb` runs.
     */
    private checkNotBuilt(fn: string, advice = ''): void {
        if (this.isBuilt) {
            throw new Error(
                `\`${fn}\` is not allowed in the \`$setEndOfChainCb\` callback.${advice}`,
            );
        }
    }

    /** One entry per `$v.preview` call, in the order the shader draws them. */
    getPreviewSites(): VideoPreviewSite[] {
        return this.previewSites;
    }

    /** Sets the opacity of the finished screen, over black. */
    setMainOpacity = (opacity: unknown): void => {
        this.checkNotBuilt('$v.setMainOpacity');
        this.main.setOpacity(opacity);
    };

    /**
     * Makes `cb` the main function, which is given the finished screen and
     * returns the picture to show.
     */
    setEndOfChainCb = (cb: unknown): void => {
        this.checkNotBuilt('$v.setEndOfChainCb');
        this.main.setFunction(cb, this.host.sourceLocation());
    };

    /**
     * A group of pictures: the mix of the tracks whose labels end in its track's
     * name, through `process`, which runs at the call.
     */
    group = (process?: unknown): VideoGroup => {
        if (this.main.running) {
            throw new Error(
                '`$v.group` is not allowed in the `$v.setEndOfChainCb` callback.',
            );
        }
        const index = this.groupCount++;
        const mix = this.addNode(
            'groupRead',
            {},
            { resource: { index, kind: 'group' } },
        );
        return new VideoGroup(
            index,
            processedMix(process, mix, this.host.sourceLocation()),
        );
    };

    /** `picture` with how it mixes into its video track, from its `.track()`. */
    track = (
        picture: VideoOutput | VideoGroup,
        options: unknown = {},
    ): VideoTrack => new VideoTrack(picture, videoTrackOptions(options));

    /** Shows `value` as the video track that `label`, at `location`, declares.
     *  `callsTrack` says the labelled code itself ends with a `.track(...)`. */
    addTrack(
        label: TrackLabel,
        value: VideoOutput | VideoTrack | VideoGroup,
        location?: PatchLocation,
        callsTrack = false,
    ): void {
        this.tracks.add(label, value, location, callsTrack);
    }

    /** What the name of the video track `name`, labelled on any line, reads. */
    trackTap(name: string): VideoTrackTap {
        const known = this.trackTaps.get(name);
        if (known !== undefined) return known;
        const { ops, value } = this.addNode(
            'trackRead',
            {},
            { resource: { key: name, kind: 'track' } },
        );
        const tap = new VideoTrackTap(value, ops);
        this.trackTaps.set(name, tap);
        return tap;
    }

    /** The strips of the video tracks, or undefined for a patch without any. */
    mixerSpec(): VideoMixerSpec | undefined {
        return this.tracks.mixerSpec(this.main.opacity);
    }

    /** The video mixer's strips in line order, then Main. */
    stripDefs(): VideoStripDef[] {
        return this.tracks.stripDefs(this.main.opacity);
    }

    /**
     * What the main function makes of the screen, or null where the patch has
     * none or `pictures`, those its tracks play into, lack the screen.
     */
    private processed(pictures: ReadonlySet<number>): VideoValue | null {
        if (!pictures.has(0)) return null;
        const shown = this.host.withBinding(VIDEO_MAIN_KEY, () =>
            this.main.process(() =>
                this.addNode('mixRead', {}, { resource: { kind: 'mix' } }),
            ),
        );
        return shown && shown.value;
    }

    /** Throws where the patch reads a picture that is not in `pictures`. */
    private checkPictureReads(pictures: ReadonlySet<number>): void {
        for (const [picture, location] of this.pictureReads) {
            if (!pictures.has(picture)) {
                throw new Error(
                    unplayedPictureMessage(picture) + lineSuffix(location),
                );
            }
        }
    }

    /**
     * The passes that draw the tracks and the previews, or null for a patch
     * with neither, nor a playhead. Only what they use is kept: the media it
     * opens, the audio it reads, and the taps the engine publishes for it. Runs
     * the main function, which may add to the patch.
     */
    build(): VideoGraph | null {
        this.tracks.resolveGroups();
        const { layers } = this.tracks;
        const pictures = new Set(layers.map(({ strip }) => strip.picture));
        const main = this.processed(pictures);
        this.isBuilt = true;
        this.checkPictureReads(pictures);
        if (
            layers.length === 0 &&
            this.previews.length === 0 &&
            this.playheads.length === 0
        ) {
            return null;
        }
        const plan = planPasses({
            delays: this.delays,
            main,
            nodes: this.nodes,
            previews: this.previews,
            tracks: layers.map(({ strip: { key, picture }, ...layer }) => ({
                ...layer,
                key,
                picture,
            })),
        });
        const passes = [
            ...plan.tracks.map(({ pass }) => pass),
            ...(plan.main === null ? [] : [plan.main]),
            ...(plan.delays === null ? [] : [plan.delays]),
            ...plan.previews.map(({ pass }) => pass),
        ];
        const nodes = passes.flatMap((pass) => pass.nodes);
        const mainSignal = layers.length > 0 ? this.main.signal : undefined;
        const resources = nodes.flatMap(({ resource }) => resource ?? []);

        // Each index a shader binds is renumbered over the passes, so what
        // none of them uses leaves no gaps.
        const scopes = keptIndices(
            resources.flatMap((r) => (r.kind === 'scope' ? [r.index] : [])),
        );
        const histories = keptIndices([
            ...resources.flatMap((r) => (r.kind === 'history' ? [r.row] : [])),
            ...scopes.flatMap((k) =>
                this.scopes[k].traces.flatMap(({ x, y }) => [x, y]),
            ),
        ]);
        const sampledSources = keptIndices(
            resources.flatMap((r) => (r.kind === 'source' ? [r.index] : [])),
        );
        const sampledSet = new Set(sampledSources);
        const playheadOnlySources = keptIndices(
            this.playheads.map((p) => p.source),
        ).filter((k) => !sampledSet.has(k));
        const sources = [...sampledSources, ...playheadOnlySources];
        const slots = keptIndices(
            [
                ...nodes.flatMap((n) => Object.values(n.inputs)),
                ...passes.flatMap(({ delays, output }) => [
                    ...(output === null ? [] : [output]),
                    ...delays.map(({ input }) => input),
                ]),
                ...scopes.flatMap((k) => scopeSettings(this.scopes[k])),
                ...plan.tracks.flatMap(({ signals }) => Object.values(signals)),
                ...(mainSignal === undefined ? [] : [mainSignal]),
            ].flatMap((v) => (v.kind === 'uniform' ? [v.slot] : [])),
        );
        const taps = keptIndices([
            ...slots.flatMap((slot) => {
                const u = this.uniforms[slot];
                return u.kind === 'tap' ? [u.tap] : [];
            }),
            ...histories.map((row) => this.histories[row].tap),
        ]);
        taps.forEach((tap, k) => {
            const { runInBinding, source } = this.tapSignals[tap];
            runInBinding(() => {
                this.host.publishTap(
                    source instanceof BaseCollection
                        ? source
                        : this.host.side(
                              new Collection(source.lane),
                              source.side,
                          ),
                    k,
                );
            });
        });

        const moveValue = <V extends VideoValue>(v: V): V =>
            v.kind === 'uniform' ? { ...v, slot: slots.indexOf(v.slot) } : v;
        const moveResource = (r: VideoResource): VideoResource => {
            switch (r.kind) {
                case 'history':
                    return { ...r, row: histories.indexOf(r.row) };
                case 'source':
                    return { ...r, index: sources.indexOf(r.index) };
                case 'scope':
                    return { ...r, index: scopes.indexOf(r.index) };
                case 'delay':
                case 'group':
                case 'last':
                case 'mix':
                case 'own':
                case 'picture':
                case 'track':
                    return r;
            }
        };
        const move = (pass: VideoPass) =>
            mapPass(pass, moveValue, moveResource);
        return {
            tracks: plan.tracks.map(({ pass, signals, ...track }) => ({
                ...track,
                pass: move(pass),
                signals: Object.fromEntries(
                    Object.entries(signals).map(([level, signal]) => [
                        level,
                        moveValue(signal),
                    ]),
                ),
            })),
            drawOrder: plan.drawOrder,
            main: {
                pass: plan.main && move(plan.main),
                ...(mainSignal !== undefined && {
                    signal: moveValue(mainSignal),
                }),
            },
            delays: plan.delays && move(plan.delays),
            previews: plan.previews.map(({ cv, pass }) => ({
                pass: move(pass),
                ...(cv !== undefined && { cv }),
            })),
            histories: histories.map((row) => ({
                ...this.histories[row],
                tap: taps.indexOf(this.histories[row].tap),
            })),
            sources: sources.map((k) => this.sources[k]),
            sampledSourceCount: sampledSources.length,
            playheads: this.playheads.map((p) => ({
                id: p.id,
                source: sources.indexOf(p.source),
            })),
            // A playlist that nothing draws has no picture to follow, so its
            // sound plays by itself.
            sounds: this.playlistSounds
                .filter(({ source }) => sources.includes(source))
                .map(({ source, sound }) => ({
                    id: this.host.followPicture(sound),
                    source: sources.indexOf(source),
                })),
            scopes: scopes.map((k) => ({
                ...this.scopes[k],
                intensity: moveValue(this.scopes[k].intensity),
                lineWidth: moveValue(this.scopes[k].lineWidth),
                persistence: moveValue(this.scopes[k].persistence),
                traces: this.scopes[k].traces.map(({ x, y }) => ({
                    x: histories.indexOf(x),
                    y: histories.indexOf(y),
                })),
            })),
            uniforms: slots.map((slot, k) => {
                const u = this.uniforms[slot];
                return u.kind === 'tap'
                    ? { ...u, slot: k, tap: taps.indexOf(u.tap) }
                    : { ...u, slot: k };
            }),
        };
    }
}

/** The distinct indices in `indices`, ascending. */
function keptIndices(indices: number[]): number[] {
    return [...new Set(indices)].sort((a, b) => a - b);
}

/** The settings of a scope that may read uniform slots. */
const scopeSettings = (scope: VideoScope): VideoSetting[] => [
    scope.intensity,
    scope.lineWidth,
    scope.persistence,
];

/** One side of one lane, as a tap carries it. */
interface LaneSide {
    lane: ModuleOutput;
    side: 'left' | 'right';
}

/** Names one lane of one output. */
const laneKey = (o: ModuleOutput) => `${o.moduleId}\0${o.portName}\0${o.lane}`;

/** A config number from `min` to `max`, or `fallback` when absent. */
function boundedNumber(
    fn: string,
    name: string,
    value: unknown,
    fallback: number,
    min: number,
    max: number,
): number {
    if (value === undefined) return fallback;
    if (typeof value !== 'number' || !(value >= min && value <= max)) {
        throw new Error(
            `${fn}: ${name} must be a number from ${min} to ${max}, got ${describe(value)}`,
        );
    }
    return value;
}

/** A `[min, max]` window in volts, `fallback` when absent. */
function voltRange(
    fn: string,
    name: string,
    value: unknown,
    fallback: [number, number] = [-5, 5],
): [number, number] {
    if (value === undefined) return fallback;
    if (
        !Array.isArray(value) ||
        value.length !== 2 ||
        !value.every(
            (v) => typeof v === 'number' && Number.isFinite(Math.fround(v)),
        ) ||
        value[0] >= value[1] ||
        !Number.isFinite(Math.fround(value[1] - value[0]))
    ) {
        throw new Error(
            `${fn}: ${name} must be [min, max] in volts with min < max, got ${describe(value)}`,
        );
    }
    return [value[0], value[1]];
}
