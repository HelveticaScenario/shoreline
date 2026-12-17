import vm from 'node:vm';
import type { ControlGroupSpec, ModuleSchema, PatchGraph } from '@modular/core';
import {
    PatchPositions,
    resolveTrackGroupPath,
    type CompiledPatch,
    type PatchLocation,
    type ResolvedInterpolation,
} from '@shoreline/lang';
import {
    DSLContext,
    hz,
    note,
    deriveLaneCountChecked,
    spreadNoteLiterals,
} from './factories';
import {
    captureSourceLocation,
    errorSourceLocation,
    lineSuffix,
    setRunningPatch,
} from './captureSourceLocation';
import type {
    AnyCollection,
    BufferOutputRef,
    Signal,
    PolySignal,
    Collection,
    CollectionWithRange,
} from './GraphBuilder';
import {
    $r,
    $cartesian,
    BaseCollection,
    DeferredModuleOutput,
    DeferredCollection,
    Bus,
    Group,
    cycleToLanes,
    replaceSignals,
    PORT_MAX_LANES,
} from './GraphBuilder';
import type { ChainFunction } from './chainModules';
import type { GrooveTemplate } from '../../shared/dsl/grooveTiming';
import { $g1, $g2, $g3 } from './signalGroups';
import { createTrackTap, type TrackTap } from './trackTap';
import type { SourceLocationInfo } from '../../shared/ipcTypes';
import type { SliderDefinition } from '../../shared/dsl/sliderTypes';
import type { ButtonDefinition } from '../../shared/dsl/buttonTypes';
import type { EqPanelDef } from '../../shared/dsl/eqPanelTypes';
import type { PianorollDef } from '../../shared/dsl/pianorollTypes';
import { resolvePianorolls } from './pianoroll';
import type { KeyframesPanelDef } from '../../shared/dsl/keyframesPanelTypes';
import { GATE_HIGH_VOLTAGE } from '../../shared/dsl/buttonTypes';
import { createControls } from './controls';
import { VIDEO_CV_RANGE } from '../../shared/dsl/controlRanges';
import { assertControlsPlaced } from './controlPlacement';
import type { ModuleChannelsRecord } from '../../shared/dsl/channels';
import type { OutputResolutionRecord } from '../../shared/dsl/outputResolutionRule';
import { $, $arrange } from './miniNotation';
import { DELAY_SITE, SUPER_SITE } from '../../shared/dsl/signalSites';
import { dslModules } from '../../shared/dsl/dslModuleDocs';
import { chainNames } from '../../shared/dsl/referenceDocs';
import { outputSetOf } from './outputResolution';
import { superDefaults } from '../../shared/dsl/superDefaults';
import { setActiveCycleFactory } from './patterns';
import { VideoGraphBuilder } from './video/VideoGraphBuilder';
import type { VideoOutput } from './video/VideoOutput';
import type {
    CompiledVideoShader,
    VideoPreviewSite,
} from '../../shared/video/videoGraph';
import { compileVideoGraph } from './video/wgslCompiler';
import { VIDEO_DOCS } from '../../shared/dsl/videoDocs';
import { enoscScalePresets } from '../../shared/dsl/enoscScales';
import { assetPath } from './assetPath';
import { selectVoice, splitVoice, type SyxVoice } from '../../shared/dx7Voice';
import { installTracks, type SlotRunnerHook } from './trackLabelRuntime';

// Augment Array.prototype with pipe() for TypeScript
declare global {
    interface Array<T> {
        pipe<U>(this: this, pipelineFunc: (self: this) => U): U;
    }
}

/**
 * Result of executing a DSL script.
 */
export interface DSLExecutionResult {
    /** The generated patch graph */
    patch: PatchGraph;
    /** Map from module ID to source location in DSL code */
    sourceLocationMap: Map<string, SourceLocationInfo>;
    /** The named values of each template, by the template's `start:end` */
    interpolationResolutions: Record<string, ResolvedInterpolation[]>;
    /** Slider definitions created by $slider() DSL function calls */
    sliders: SliderDefinition[];
    /** Button definitions created by $btn()/$toggleBtn() DSL function calls */
    buttons: ButtonDefinition[];
    /** The line each call ends on, by its offset in the patch */
    callEndLines: Record<number, number>;
    /** Inline panels of the EQs showing one */
    eqPanels: EqPanelDef[];
    /** One piano roll per `.pianoroll()` call */
    pianorolls: PianorollDef[];
    /** Inline panels of the keyframes showing one */
    keyframesPanels: KeyframesPanelDef[];
    /** Shader for the video renderer; null when the patch has no `$v.out` or `$v.preview` */
    video: CompiledVideoShader | null;
    /** One entry per `$v.preview` call, in the order the shader draws them */
    videoPreviews: VideoPreviewSite[];
    /** Every contextual output choice made while the script ran */
    outputResolutions: OutputResolutionRecord[];
    /** The channels of every module the script built from a file */
    moduleChannels: ModuleChannelsRecord[];
}

/** What the engine reports about a decoded WAV or media audio track. */
interface LoadedWav {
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

/** The `wav` parameter value that refers to decoded audio held by the engine. */
function wavRef(info: LoadedWav) {
    return {
        type: 'wav_ref' as const,
        path: info.path,
        channels: info.channels,
        mtime: info.mtime,
    };
}

/** What `$wavMeta` reports about a file. */
function wavMeta(info: LoadedWav) {
    return {
        path: info.path,
        channels: info.channels,
        sampleRate: info.sampleRate,
        frameCount: info.frameCount,
        duration: info.duration,
        bitDepth: info.bitDepth,
        ...(info.pitch != null && { pitch: info.pitch }),
        ...(info.playback != null && { playback: info.playback }),
        ...(info.bpm != null && { bpm: info.bpm }),
        ...(info.beats != null && { beats: info.beats }),
        ...(info.timeSignature != null && {
            timeSignature: {
                num: info.timeSignature.num,
                den: info.timeSignature.den,
            },
        }),
        ...(info.barCount != null && { barCount: info.barCount }),
        loops: info.loops.map((l) => ({
            type: l.loopType as 'forward' | 'pingpong' | 'backward',
            start: l.start,
            end: l.end,
        })),
        cuePoints: info.cuePoints.map((c) => ({
            position: c.position,
            label: c.label,
        })),
    };
}
export interface DSLExecutionOptions {
    sampleRate?: number;
    /**
     * Channel count of the audio input device, which is how wide `$inputMono`
     * is built (and `$input`, in pairs). Read at execution time, so a device
     * swap reaches them on the next run of the patch. Clamped to
     * 1..PORT_MAX_LANES, and defaults to the maximum for callers with no
     * device to report — the inputs never truncate silently, they only narrow
     * when a host says how wide the device is.
     */
    inputChannels?: number;
    /** Whether a workspace-relative path names an existing file, for media errors. */
    mediaExists?: (path: string) => boolean;
    workspaceRoot?: string | null;
    /** Decodes a WAV file named by a `/`-rooted workspace path. */
    loadWav?: (path: string) => LoadedWav;
    /**
     * Decodes the audio track of a workspace media file, or returns null when
     * it has none. The returned `path` names the decoded audio for a `Wav`.
     */
    loadMediaAudio?: (path: string) => LoadedWav | null;
    /**
     * Traces the SVG file named by a `/`-rooted workspace or `builtin/` path
     * into the engine, returning the reference a patch names it by.
     */
    loadDrawing?: (
        path: string,
        blend?: boolean,
    ) => { path: string; mtime: number; aspect?: number };
    /** The DX7 voices of a `.syx` file named by a workspace or builtin path. */
    loadSyx?: (path: string) => SyxVoice[];
    /** Optional per-slot runner hook for `.sl2` sub-program execution (`__sl_slot`). */
    slotRunner?: SlotRunnerHook;
    /** Additional track names (e.g. retained stale tracks) to expose as `TrackTap` getters during a partial probe. */
    extraTrackNames?: readonly string[];
    /** If this returns true right after script execution, skip `toPatch()` finalization (used by partial slot probes). */
    skipFinalize?: () => boolean;
}

// Install pipe() on Array.prototype so arrays in the DSL can use it.
// Non-enumerable to avoid polluting for-in loops.
if (typeof Array.prototype.pipe !== 'function') {
    Object.defineProperty(Array.prototype, 'pipe', {
        configurable: true,
        enumerable: false,
        value: function pipe<T>(
            this: unknown,
            pipelineFunc: (self: typeof this) => T,
        ): T {
            return pipelineFunc(this);
        },
        writable: true,
    });
}

/** The forms in which DSL errors name their own line. */
const DSL_LINE_TEXT = /\bat line \d+|\(line \d+\)/;

/**
 * Runs a compiled patch and returns the resulting PatchGraph with source
 * locations. Every position the result and its errors report is in the patch's
 * own text.
 */
function buildControlGroupSpecs(
    sliders: readonly SliderDefinition[],
    buttons: readonly ButtonDefinition[],
    groups: readonly { group: string[]; label: string }[],
): ControlGroupSpec[] {
    const byKey = new Map<string, ControlGroupSpec>();
    const ensureGroup = (path: readonly string[]): ControlGroupSpec | null => {
        if (path.length === 0) {
            return null;
        }
        const key = JSON.stringify(path);
        let spec = byKey.get(key);
        if (!spec) {
            spec = { controlModuleIds: [], path: [...path] };
            byKey.set(key, spec);
        }
        return spec;
    };
    for (const g of groups) {
        ensureGroup([...g.group, g.label]);
    }
    for (const control of [...sliders, ...buttons]) {
        const spec = ensureGroup(control.group);
        if (spec) {
            spec.controlModuleIds.push(control.moduleId);
        }
    }
    return [...byKey.values()];
}

export function executePatchScript(
    compiled: CompiledPatch,
    schemas: ModuleSchema[],
    options: DSLExecutionOptions = {},
): DSLExecutionResult {
    const { jsCode, runTable, trackCallSpans } = compiled;
    const dialect = compiled.dialect ?? 'sl';
    const positions = new PatchPositions(compiled);

    // Create DSL context
    // Console.log('Executing DSL script with schemas:', schemas);
    const context = new DSLContext(schemas, dialect);
    const builder = context.getBuilder();
    const sampleRate = options.sampleRate ?? 48_000;

    // Create the execution environment with all DSL functions
    // Remove _clock from user-facing namespace (it's internal, used only for ROOT_CLOCK)
    const {
        _clock,
        _videoTap,
        _videoPlayhead,
        _mediaAudio,
        _smoothControl,
        _pianoroll,
        ...userNamespaceTree
    } = context.namespaceTree;

    if (typeof _clock !== 'function') {
        throw new Error(
            'DSL execution error: "_clock" module not found in schemas',
        );
    }

    const signal = context.namespaceTree['$signal'];
    if (typeof signal !== 'function') {
        throw new Error(
            'DSL execution error: "$signal" module not found in schemas',
        );
    }

    // Create default clock module that runs at 120 BPM
    const $clock = builder.withInternalId(() =>
        _clock(120, 4, 4, {
            id: 'ROOT_CLOCK',
        }),
    );

    const inputChannels = Math.min(
        Math.max(options.inputChannels ?? PORT_MAX_LANES, 1),
        PORT_MAX_LANES,
    );
    const rootInput = builder.withInternalId(() =>
        signal(
            Array.from({ length: inputChannels }, (_, i) => ({
                lane: i,
                module: 'HIDDEN_AUDIO_IN',
                port: 'input',
                type: 'cable',
            })),
            { id: 'ROOT_INPUT' },
        ),
    );

    // `$input` pairs the device channels into stereo lanes, (0, 1), (2, 3), …,
    // with an odd last channel on both sides. It is built on first read, so a
    // patch that never reads it runs no `$stereo`.
    const stereo = context.namespaceTree['$stereo'];
    if (typeof stereo !== 'function') {
        throw new Error(
            'DSL execution error: "$stereo" module not found in schemas',
        );
    }
    let stereoInput: unknown;
    const readStereoInput = () => {
        if (stereoInput === undefined) {
            const channels = [...rootInput];
            const left = channels.filter((_, i) => i % 2 === 0);
            const right = left.map((_, i) => channels[2 * i + 1] ?? left[i]);
            stereoInput = builder.withBinding(null, () =>
                builder.withInternalId(() =>
                    stereo(left, right, { id: 'ROOT_INPUT_STEREO' }),
                ),
            );
        }
        return stereoInput;
    };

    const assertTopLevelSetting = (callee: string): void => {
        if (dialect === 'sl2' && builder.currentBinding !== callee) {
            throw new Error(
                `${callee} must be called at the top level of a .sl2 patch, not inside a track or const`,
            );
        }
    };

    // Create functions to set global tempo and output gain
    const $setTempo = (tempo: number) => {
        assertTopLevelSetting('$setTempo');
        if (
            typeof tempo !== 'number' ||
            !Number.isFinite(tempo) ||
            tempo <= 0
        ) {
            throw new Error(
                `$setTempo: tempo must be a finite number greater than 0, got ${tempo}`,
            );
        }
        builder.setTempo(tempo);
    };
    const $setMainGain = (gain: PolySignal) => {
        assertTopLevelSetting('$setMainGain');
        builder.setMainGain(gain);
    };

    const $setTimeSignature = (numerator: number, denominator: number) => {
        assertTopLevelSetting('$setTimeSignature');
        if (!Number.isInteger(numerator) || numerator < 1) {
            throw new Error(
                `$setTimeSignature: numerator must be a positive integer, got ${numerator}`,
            );
        }
        if (!Number.isInteger(denominator) || denominator < 1) {
            throw new Error(
                `$setTimeSignature: denominator must be a positive integer, got ${denominator}`,
            );
        }
        builder.setTimeSignature(numerator, denominator);
    };

    // Shape is checked here; step ordering and ranges are validated in Rust.
    const $setGroove = (template: GrooveTemplate) => {
        assertTopLevelSetting('$setGroove');
        if (
            typeof template !== 'object' ||
            template === null ||
            !Array.isArray(template.timing)
        ) {
            throw new Error(
                '$setGroove: expected a groove template with a `timing` array, e.g. $setGroove($swing(0.6))',
            );
        }
        builder.setGroove(template);
    };

    const $swing = (
        ratio: number,
        config: { grid?: number; humanize?: number } = {},
    ): GrooveTemplate => {
        if (typeof ratio !== 'number' || !(ratio > 0 && ratio < 1)) {
            throw new Error(
                `$swing: ratio must be a number between 0 and 1 (0.5 is straight), got ${ratio}`,
            );
        }
        if (
            typeof config !== 'object' ||
            config === null ||
            Array.isArray(config)
        ) {
            throw new Error(
                '$swing: expected a config object as the second argument, e.g. $swing(0.66, { grid: 8 })',
            );
        }
        const { grid = 16, humanize = 0 } = config;
        if (typeof humanize !== 'number' || !(humanize >= 0)) {
            throw new Error(
                `$swing: humanize must be a number 0 or greater, got ${humanize}`,
            );
        }
        // The pair spans two grid steps; the second starts `2 * ratio` steps in.
        const template: GrooveTemplate = { grid, timing: [0, 2 * ratio - 1] };
        if (humanize > 0) {
            template.random = humanize;
        }
        return template;
    };

    /**
     * Create a DeferredCollection with placeholder signals that can be assigned later.
     * Useful for feedback loops and forward references.
     * @param lanes - Number of deferred outputs (1-64, default 1)
     */
    const $deferred = (lanes: number = 1): DeferredCollection => {
        if (lanes < 1 || lanes > PORT_MAX_LANES) {
            throw new Error(
                `deferred() lanes must be between 1 and ${PORT_MAX_LANES}, got ${lanes}`,
            );
        }
        const items: DeferredModuleOutput[] = [];
        for (let i = 0; i < lanes; i++) {
            items.push(new DeferredModuleOutput(builder));
        }
        return new DeferredCollection(...items);
    };

    const $trackTap = (label: string): TrackTap =>
        createTrackTap(builder, label);

    const $bus = (process?: unknown): Bus => new Bus(builder, process);

    const $group = (process?: unknown): Group => new Group(builder, process);

    const $setEndOfChainCb = (
        cb: (mixed: Collection) => Collection | CollectionWithRange,
    ) => {
        assertTopLevelSetting('$setEndOfChainCb');
        builder.setEndOfChainCb(cb);
    };

    const $buffer = (
        input: Signal | AnyCollection,
        lengthSeconds: number,
        config?: { id?: string },
    ): BufferOutputRef => {
        if (
            typeof lengthSeconds !== 'number' ||
            !Number.isFinite(lengthSeconds)
        ) {
            throw new Error('$buffer() lengthSeconds must be a finite number');
        }
        if (lengthSeconds <= 0) {
            throw new Error(
                `$buffer() lengthSeconds must be greater than 0, got ${lengthSeconds}`,
            );
        }

        if (dialect === 'sl2' && config?.id !== undefined) {
            throw new Error(
                '$buffer: explicit `id` is not allowed in .sl2; module IDs are derived from their binding',
            );
        }

        const sourceLocation = captureSourceLocation();

        return builder.buildModule(
            '$buffer',
            config?.id,
            sourceLocation,
            (node): BufferOutputRef => {
                // Resolve the input signal and set params
                const notes = spreadNoteLiterals(input);
                node._setParam('input', replaceSignals(notes));
                builder.setModuleChannels(
                    node.id,
                    builder.liftedChannelsOf([notes]),
                );
                node._setParam('length', lengthSeconds);

                // Derive lane count from the input signal
                const derivedLanes = deriveLaneCountChecked(
                    '$buffer',
                    node.getParamsSnapshot(),
                    sourceLocation,
                );
                if (derivedLanes !== undefined) {
                    node._setDerivedLaneCount(derivedLanes);
                }
                const lanes = derivedLanes ?? 1;

                const frameCount = Math.max(
                    1,
                    Math.ceil(lengthSeconds * sampleRate),
                );

                return {
                    type: 'buffer_ref',
                    module: node.id,
                    port: 'buffer',
                    lanes,
                    frameCount,
                };
            },
        );
    };

    const $cycle = userNamespaceTree['$cycle'];
    if (typeof $cycle !== 'function') {
        throw new Error(
            'DSL execution error: "$cycle" module not found in schemas',
        );
    }
    // Numbers convert here; a frequency that includes a signal converts on the
    // audio thread through `_hz`. Note and Hz strings are already pitches, so
    // they are rejected rather than read as a frequency.
    const $hzToV = (frequency: number | PolySignal) => {
        if (typeof frequency === 'number') {
            return hz(frequency);
        }
        const items = Array.isArray(frequency) ? frequency : [frequency];
        for (const item of items) {
            if (typeof item === 'string') {
                throw new Error(
                    `$hzToV takes a frequency in Hz, not "${item}": note and Hz strings are already pitches`,
                );
            }
            if (typeof item === 'number') {
                hz(item);
            }
        }
        if (items.every((item) => typeof item === 'number')) {
            return items.map((item) => hz(item));
        }
        return builder.getFactory('_hz')(frequency) as Collection;
    };
    const $mix = userNamespaceTree['$mix'];
    const $delayRead = userNamespaceTree['$delayRead'];
    const $clamp = userNamespaceTree['$clamp'];
    if (
        typeof $mix !== 'function' ||
        typeof $delayRead !== 'function' ||
        typeof $clamp !== 'function'
    ) {
        throw new Error(
            'DSL execution error: "$delay" requires "$mix", "$delayRead", and "$clamp" modules',
        );
    }

    // Documented with `$delay`'s declaration (`dslModuleDocs.ts`).
    interface DelayOptions {
        feedback?: PolySignal;
        feedbackCb?: (mixed: Collection) => Collection;
        maxTime?: number;
    }

    // Lane count of a polysignal argument: collections and arrays
    // contribute their (flattened) length; a single output or scalar counts as
    // one. Used to size the feedback `$deferred` to the widest param.
    const polyLanes = (v: unknown): number => {
        if (v instanceof BaseCollection) return Math.max(1, v.length);
        if (Array.isArray(v)) {
            return v.reduce((n, e) => n + polyLanes(e), 0);
        }
        return 1;
    };

    // Sums `input` with the attenuated feedback, passes the mix through
    // `feedbackCb`, writes it into a `$buffer` and reads it back `time` late.
    const $delay = (
        input: Collection,
        time: PolySignal,
        opts?: DelayOptions,
    ): Collection => {
        const signals: Record<string, unknown> = {
            feedback: opts?.feedback,
            input,
            time,
        };
        // The modules are built out of sight, so the module roots among the
        // signals are recorded against the `$delay` call itself.
        return builder.outputResolver.withCall(
            Object.entries(DELAY_SITE.inputs).map(([name, inputClass]) => [
                name,
                signals[name],
                inputClass,
            ]),
            () => {
                const feedback = $clamp(opts?.feedback ?? 2.5, {
                    min: 0,
                    max: 5,
                }) as Collection;
                const maxTime = opts?.maxTime ?? 5;
                // Size the feedback path to the widest polysignal param so a poly
                // `time` or `feedback` is not truncated when it exceeds `input`.
                const lanes = Math.max(
                    1,
                    polyLanes(input),
                    polyLanes(time),
                    polyLanes(opts?.feedback ?? 2.5),
                );
                const def = $deferred(lanes);
                // Broadcast a narrower input across the feedback width so every lane
                // is excited by the dry signal (otherwise the extra lanes carry
                // only feedback and decay to silence — `$mix` skips, not cycles, a
                // narrower input group's missing lanes).
                const mixed = $mix([
                    cycleToLanes(input, lanes),
                    def,
                ]) as Collection;
                // Colour every recirculation: process the dry-plus-feedback mix before
                // it is written to the buffer.
                const { feedbackCb } = opts ?? {};
                const buffered = feedbackCb
                    ? builder.outputResolver.withUserCode(() =>
                          feedbackCb(mixed),
                      )
                    : mixed;
                const buf = $buffer(buffered, maxTime);
                const delayed = $delayRead(buf, time) as Collection;
                def.set(builder.getFactory('$amp')(delayed, feedback));
                return delayed;
            },
        );
    };

    const $unison = userNamespaceTree['$unison'];
    const $stereoFold = userNamespaceTree['$stereoFold'];
    const superDefault = superDefaults(schemas);
    if (
        typeof $unison !== 'function' ||
        typeof $stereoFold !== 'function' ||
        !superDefault
    ) {
        throw new Error(
            'DSL execution error: "$super" requires "$unison", "$stereoFold" and "$supersaw"',
        );
    }

    // Documented with `$super`'s declaration (`dslModuleDocs.ts`).
    interface SuperOptions {
        unison?: number;
        detune?: PolySignal;
        width?: PolySignal;
    }

    type SuperVoice = (
        voices: Collection,
        options: { phaseOffset: Collection },
    ) => Collection;

    const $super = (
        freq: PolySignal,
        cb: SuperVoice,
        opts: SuperOptions = {},
    ): Collection => {
        if (typeof cb !== 'function') {
            throw new TypeError(
                "$super: pass a function that builds one voice, e.g. $super('c3', (freq, { phaseOffset }) => $saw(freq, { phaseOffset }))",
            );
        }
        if (typeof opts !== 'object' || opts === null) {
            throw new TypeError(
                '$super: options must be an object, e.g. { unison: 7, detune: 0.3, width: 4 }',
            );
        }
        const { unison = superDefault.unison, detune, width } = opts;
        const signals: Record<string, unknown> = { detune, freq, width };
        return builder.outputResolver.withCall(
            Object.entries(SUPER_SITE.inputs).map(([name, inputClass]) => [
                name,
                signals[name],
                inputClass,
            ]),
            () => {
                const voices = $unison(freq, unison, detune) as Collection;
                const phaseOffset = outputSetOf(voices)?.values
                    .phase as Collection;
                const voice = builder.outputResolver.withUserCode(() =>
                    cb(voices, { phaseOffset }),
                );
                return $stereoFold(voice, unison, width) as Collection;
            },
        );
    };

    // Modules built from others have no schema, so the ones their docs mark
    // `chainable` (`dslModuleDocs.ts`) are made chain methods here.
    const builtChains: Record<string, ChainFunction> = {
        delay: (self, ...args) =>
            $delay(
                self as Collection,
                ...(args as [PolySignal, DelayOptions?]),
            ),
        super: (self, ...args) =>
            $super(
                self as Collection,
                ...(args as [SuperVoice, SuperOptions?]),
            ),
    };
    const chained = chainNames(dslModules(schemas));
    const unmatched = [
        ...chained.filter((name) => !(name in builtChains)),
        ...Object.keys(builtChains).filter((name) => !chained.includes(name)),
    ];
    if (unmatched.length > 0) {
        throw new Error(
            `DSL execution error: chainable in the docs but not here, or here but not in the docs: ${unmatched.join(', ')}`,
        );
    }
    for (const name of chained) {
        builder.registerChainMethod(name, builtChains[name]);
    }

    const $keyframes = userNamespaceTree['$keyframes'];
    if (typeof $keyframes !== 'function') {
        throw new Error(
            'DSL execution error: "$cross" requires "$keyframes" module',
        );
    }

    const $cross = (
        count: number,
        playhead: PolySignal,
        range: [number, number] = [0, 5],
        curve?: unknown,
    ): Collection => {
        const frames: unknown[][] = [];
        for (let i = 0; i < count; i++) {
            const frame: Signal[] = Array.from(
                { length: count },
                () => range[0],
            );
            frame[i] = range[1];
            const position = count > 1 ? i / (count - 1) : 0;
            frames.push(
                curve === undefined
                    ? [frame, position]
                    : [frame, position, curve],
            );
        }
        return $keyframes(frames, { playhead, ui: false }) as Collection;
    };

    if (typeof _smoothControl !== 'function') {
        throw new Error(
            'DSL execution error: "_smoothControl" module not found in schemas',
        );
    }

    // Control factories; their collectors fill as the patch calls them.
    const controlFactories = { $signal: signal, _smoothControl };
    const trackParentByName = new Map<string, string | null>();
    if (dialect === 'sl2') {
        for (const { label } of trackCallSpans) {
            if (!trackParentByName.has(label.name)) {
                trackParentByName.set(label.name, label.group);
            }
        }
    }
    const defaultBindingGroup = (location?: PatchLocation): string[] => {
        if (runTable.bindings) {
            if (!location) {
                return [];
            }
            const lexical = runTable.bindings.find(
                ({ end, start }) =>
                    start <= location.offset && location.offset <= end,
            );
            return lexical ? [...lexical.path] : [];
        }
        const binding = builder.currentBinding;
        if (binding === null) {
            return [];
        }
        return resolveTrackGroupPath(binding, (t) => trackParentByName.get(t));
    };
    const controls = createControls({
        ...(dialect === 'sl2' ? { defaultGroup: defaultBindingGroup } : {}),
        rangedSignal: (moduleType, value, id, range) =>
            builder.withInternalId(
                () =>
                    controlFactories[moduleType](value, {
                        ...range,
                        id,
                    }) as CollectionWithRange,
            ),
    });

    if (typeof _pianoroll !== 'function') {
        throw new Error(
            'DSL execution error: "_pianoroll" module not found in schemas',
        );
    }
    if (typeof _videoTap !== 'function') {
        throw new Error(
            'DSL execution error: "_videoTap" module not found in schemas',
        );
    }
    if (typeof _videoPlayhead !== 'function') {
        throw new Error(
            'DSL execution error: "_videoPlayhead" module not found in schemas',
        );
    }
    if (typeof _mediaAudio !== 'function') {
        throw new Error(
            'DSL execution error: "_mediaAudio" module not found in schemas',
        );
    }
    const $left = userNamespaceTree['$left'];
    const $right = userNamespaceTree['$right'];
    if (typeof $left !== 'function' || typeof $right !== 'function') {
        throw new Error(
            'DSL execution error: "$scopeXY" requires "$left" and "$right" modules',
        );
    }
    const videoBuilder = new VideoGraphBuilder({
        controlValue: (moduleId) => {
            const slider = controls.sliders.find(
                (s) => s.moduleId === moduleId,
            );
            if (slider) return slider.value;
            const button = controls.buttons.find(
                (b) => b.moduleId === moduleId,
            );
            if (button) return button.value ? GATE_HIGH_VOLTAGE : 0;
            return undefined;
        },
        publishTap: (output, slot) => {
            _videoTap(output, slot);
        },
        side: (output, side) =>
            (side === 'left' ? $left : $right)(output) as Collection,
        channelsOf: (output) => builder.channelsOf(output),
        drawingBoundsOf: (output) => builder.drawingBoundsOf(output),
        cvSignal: (id) =>
            builder.withBinding(null, () =>
                builder.withInternalId(
                    () =>
                        signal(0, {
                            ...VIDEO_CV_RANGE,
                            id,
                        }) as CollectionWithRange,
                ),
            ),
        playheadSignal: (id, initialValue) =>
            builder.withBinding(null, () =>
                builder.withInternalId(
                    () => _videoPlayhead(initialValue, { id }) as Collection,
                ),
            ),
        mediaAudio: (path, playback) => {
            if (!options.loadMediaAudio) {
                throw new Error(
                    '$v.video(...).audio: media audio loading is not available',
                );
            }
            const info = wavTimer.run(() => options.loadMediaAudio!(path));
            if (info === null) {
                throw new Error(`$v.video(...).audio: "/${path}" has no audio`);
            }
            return _mediaAudio(wavRef(info), playback) as Collection;
        },
        captureBinding: () => {
            const captured = builder.currentBinding;
            return <T>(fn: () => T): T => builder.withBinding(captured, fn);
        },
        mediaExists: options.mediaExists,
        sourceLocation: captureSourceLocation,
        constantSignal: (value) => signal(value) as Collection,
    });

    /** `$v.scopeXY(...)` shown as the patch's picture. */
    const $scopeXY = (
        ...args: Parameters<VideoGraphBuilder['scopeXY']>
    ): VideoOutput => videoBuilder.out(videoBuilder.scopeXY(...args));

    // Wall-clock time this run spends inside synchronous asset-loading host
    // calls (WAV/SYX/SVG). The vm timeout below measures total wall-clock time
    // of the run, so this distinguishes a patch stuck in a loop from one
    // legitimately spending its budget decoding samples or tracing drawings
    // from disk. `activeStart` marks a load in flight: the timeout terminates
    // all JS in the isolate, so the post-load accumulation may never run and
    // `totalMs()` must count the interrupted load itself.
    const makeLoadTimer = () => {
        let elapsedMs = 0;
        let activeStart: number | null = null;
        return {
            run<T>(load: () => T): T {
                const start = performance.now();
                activeStart = start;
                try {
                    return load();
                } finally {
                    // Also on throw: the time was still spent loading, and a
                    // stale activeStart would bill everything after a caught
                    // load failure — even an infinite loop — to asset loading.
                    elapsedMs += performance.now() - start;
                    activeStart = null;
                }
            },
            totalMs(): number {
                return (
                    elapsedMs +
                    (activeStart !== null ? performance.now() - activeStart : 0)
                );
            },
        };
    };
    const wavTimer = makeLoadTimer();
    const drawingTimer = makeLoadTimer();

    /** Decodes the file at a `/`-rooted workspace path, or an error naming `fn`. */
    const loadWavFile = (fn: string, path: unknown): LoadedWav => {
        const rooted = assetPath(fn, path, 'wav');
        if (!options.loadWav) {
            throw new Error(`${fn}: WAV loading is not available`);
        }
        return wavTimer.run(() => options.loadWav!(rooted));
    };
    context.setWavResolver((module, path) => wavRef(loadWavFile(module, path)));
    context.setDrawingResolver((module, path, blend) => {
        const rooted = assetPath(module, path, 'drawing');
        if (!options.loadDrawing) {
            throw new Error(`${module}: drawing loading is not available`);
        }
        const info = drawingTimer.run(() =>
            options.loadDrawing!(rooted, blend),
        );
        return {
            aspect: info.aspect,
            ref: {
                mtime: info.mtime,
                path: info.path,
                type: 'drawing_ref' as const,
            },
        };
    });
    context.setDx7VoiceResolver((module, value) => {
        const { path, voice } =
            typeof value === 'string'
                ? splitVoice(value)
                : { path: value, voice: null };
        const rooted = assetPath(module, path, 'syx');
        if (!options.loadSyx) {
            throw new Error(`${module}: .syx loading is not available`);
        }
        const voices = wavTimer.run(() => options.loadSyx!(rooted));
        return selectVoice(module, rooted, voice, voices);
    });

    /** The format, tempo, loops and cue points of a WAV file. */
    const $wavMeta = (path: string) => wavMeta(loadWavFile('$wavMeta', path));

    /**
     * $phase.* DSL helpers produce phase-warp descriptors for modules that
     * accept a `PhaseWarp` (`$wavetable`, `$enosc`, `$pWarp`).
     *
     * Each helper returns a plain JSON object whose shape matches the Rust
     * `PhaseWarp` deserializer (`#[serde(tag = "type", rename_all = "camelCase")]`).
     *
     * Inner signal-valued fields are passed through `replaceSignals` so that
     * ModuleOutputs / Collections are converted to the same wire format used
     * for module-factory params.
     *
     * Warps are composable: each returned descriptor has a `.pipe(fn)` method,
     * and the optional second argument to each helper feeds this warp's output
     * phase into `next`.
     */
    function wrapWarp(descriptor: Record<string, unknown>): Record<
        string,
        unknown
    > & {
        pipe: <T>(fn: (self: Record<string, unknown>) => T) => T;
    } {
        const t = { ...descriptor } as Record<string, unknown> & {
            pipe: <T>(fn: (self: Record<string, unknown>) => T) => T;
        };
        Object.defineProperty(t, 'pipe', {
            value: <T>(fn: (self: typeof t) => T): T => fn(t),
            enumerable: false,
            writable: false,
            configurable: false,
        });
        return t;
    }

    const warpHelper =
        (type: string, field: string) => (value: unknown, next?: unknown) => {
            const t = wrapWarp({
                type,
                [field]: replaceSignals(spreadNoteLiterals(value)),
            });
            return next !== undefined
                ? wrapWarp({ type: 'pipe', first: t, second: next })
                : t;
        };

    const $phase = {
        mirror: warpHelper('mirror', 'amount'),
        bend: warpHelper('bend', 'amount'),
        sync: warpHelper('sync', 'ratio'),
        fold: warpHelper('fold', 'amount'),
        pwm: warpHelper('pwm', 'width'),
        pulsar: warpHelper('pulsar', 'amount'),
        crush: warpHelper('crush', 'amount'),
        feedback: warpHelper('feedback', 'amount'),
    };

    /**
     * `$enosc.scale.*` holds the `EnoscScale` descriptors `$enosc`'s `scale`
     * param takes: each preset is `{ type: <preset> }`, and `custom` returns
     * `{ type: 'custom', notes, repeatsOctave }`. The engine validates them.
     */
    // Each preset is a getter, so every use gets its own descriptor object.
    const enoscScale: Record<string, unknown> = {};
    for (const { name: type } of enoscScalePresets(schemas)) {
        Object.defineProperty(enoscScale, type, {
            get: () => ({ type }),
            enumerable: true,
        });
    }
    enoscScale.custom = (notes: string, repeatsOctave: unknown) => {
        if (typeof notes !== 'string') {
            throw new TypeError(
                '$enosc.scale.custom: notes must be a space-separated string of semitones, e.g. "0 3 7"',
            );
        }
        const values = notes.trim().split(/\s+/).filter(Boolean).map(Number);
        if (values.some((v) => !Number.isFinite(v))) {
            throw new TypeError(
                `$enosc.scale.custom: "${notes}" is not a space-separated list of numbers`,
            );
        }
        if (typeof repeatsOctave !== 'boolean') {
            throw new TypeError(
                '$enosc.scale.custom: repeatsOctave must be true or false',
            );
        }
        return { type: 'custom', notes: values, repeatsOctave };
    };
    const enoscFactory = userNamespaceTree['$enosc'];
    if (typeof enoscFactory === 'function') {
        Object.defineProperty(enoscFactory, 'scale', {
            value: Object.freeze(enoscScale),
            enumerable: true,
            configurable: true,
        });
    }

    const exposedNamespaceTree =
        dialect === 'sl2'
            ? Object.fromEntries(
                  Object.entries(userNamespaceTree).filter(
                      ([name]) => name !== '$cycle',
                  ),
              )
            : userNamespaceTree;

    const dslGlobals = {
        // Prefixed namespace tree (modules and namespaces, minus _clock and in .sl2 minus $cycle)
        ...exposedNamespaceTree,
        // Helper functions with $ prefix
        $hzToV,
        $note: note,
        // Mini-notation patterns: $(source), $`source` and $arrange(...) of
        // sections. Each is the $cycle that plays it.
        $,
        $arrange,
        // Phase-warp descriptors for $wavetable, $enosc and $pWarp
        $phase,
        // Collection helpers
        $c: builder.$c.bind(builder),
        $r,
        $cartesian,
        // Cartesian signal groups — tag a param value so groups multiply
        // across a module instead of cycling together
        $g1,
        $g2,
        $g3,
        // Deferred signal helper
        $deferred,
        // Panel controls
        $slider: controls.$slider,
        $btn: controls.$btn,
        $toggleBtn: controls.$toggleBtn,
        $cGroup: controls.$cGroup,
        // Bus
        $bus,
        $group,
        $trackTap,
        // Global settings
        $setTempo,
        $setMainGain,
        $setTimeSignature,
        $setGroove,
        $swing,
        $setEndOfChainCb,
        // XY background oscilloscope
        $scopeXY,
        // Video synthesis
        $v: Object.fromEntries(
            VIDEO_DOCS.map(({ name }) => [
                name,
                videoBuilder[name as keyof VideoGraphBuilder],
            ]),
        ),
        $buffer,
        $delay,
        $super,
        $cross,
        $wavMeta,
        // Built-in modules
        $clock,
        $inputMono: rootInput,
    };

    // Console.log(dslGlobals);

    // The patch is the body of a strict function, so its `var`s and functions
    // are its own names, like its `const`s. It starts a line, so its columns are
    // V8's.
    const scriptBody = `'use strict'; (function () {
${jsCode}
})();`;
    const wrapperLines = 1;

    setRunningPatch({ positions, wrapperLines });
    setActiveCycleFactory($cycle, {
        currentBinding: () => builder.currentBinding,
        dialect,
        withBinding: (name, fn) => builder.withBinding(name, fn),
    });

    // Cap on synchronous script execution. A non-terminating patch script
    // (e.g. an accidental infinite loop) raises a catchable error instead of
    // blocking the Electron main process forever.
    const executionTimeoutMs = 5000;

    try {
        // Execute the script in a vm context so the timeout applies. The DSL
        // globals are the sandbox's globals; they are host objects, so
        // instanceof checks against host classes keep working. The default
        // script filename contains `<anonymous>`, which captureSourceLocation
        // relies on to find DSL stack frames.
        const script = new vm.Script(scriptBody);
        const sandbox = vm.createContext({
            ...dslGlobals,
            console,
            structuredClone,
        });
        Object.defineProperty(sandbox, '$input', {
            enumerable: true,
            get: readStereoInput,
        });
        installTracks(
            sandbox,
            builder,
            trackCallSpans,
            positions,
            options.slotRunner,
            options.extraTrackNames,
        );
        // The sandbox is its own realm: array literals in the patch script use
        // the sandbox's Array.prototype, so pipe() must be installed there too
        // (mirroring the host-side installation above). The explicit filename
        // keeps `<anonymous>` out of the installer's stack frames, so
        // captureSourceLocation never mistakes the installer's `pipe` frame
        // for the user's call site.
        vm.runInContext(
            `Object.defineProperty(Array.prototype, 'pipe', {
                configurable: true,
                enumerable: false,
                value: function pipe(pipelineFunc) { return pipelineFunc(this); },
                writable: true,
            });`,
            sandbox,
            { filename: 'dsl-pipe-installer.js' },
        );
        script.runInContext(sandbox, { timeout: executionTimeoutMs });

        if (options.skipFinalize?.()) {
            return {
                buttons: [],
                callEndLines: {},
                eqPanels: [],
                interpolationResolutions: {},
                keyframesPanels: [],
                moduleChannels: [],
                outputResolutions: [],
                patch: { modules: [], scopes: [], vuMeters: [] },
                pianorolls: [],
                sliders: [],
                sourceLocationMap: new Map(),
                video: null,
                videoPreviews: [],
            };
        }

        const pianorolls = resolvePianorolls(
            builder,
            builder.takePianorollRequests(),
            (pitch, rollOptions) =>
                (
                    _pianoroll(pitch, rollOptions) as {
                        items: { moduleId: string }[];
                    }
                ).items[0].moduleId,
        );
        // The video graph goes first: building it publishes the audio taps
        // it reads into the patch.
        const videoGraph = videoBuilder.build();
        const resultBuilder = context.getBuilder();
        const patch = resultBuilder.toPatch();
        assertControlsPlaced(runTable.controls, [
            ...controls.sliders,
            ...controls.buttons,
            ...controls.groups,
        ]);
        const controlGroups = buildControlGroupSpecs(
            controls.sliders,
            controls.buttons,
            controls.groups,
        );
        if (controlGroups.length > 0) {
            patch.controlGroups = controlGroups;
        }
        const sourceLocationMap = resultBuilder.getSourceLocationMap();

        return {
            buttons: controls.buttons,
            callEndLines: Object.fromEntries(
                runTable.calls.map(({ anchor, endLine }) => [anchor, endLine]),
            ),
            eqPanels: resultBuilder.getEqPanels(),
            keyframesPanels: resultBuilder.getKeyframesPanels(),
            interpolationResolutions: Object.fromEntries(
                runTable.interpolations.map(({ parts, span }) => [
                    `${span.start}:${span.end}`,
                    parts,
                ]),
            ),
            moduleChannels: resultBuilder.moduleChannelRecords,
            outputResolutions: resultBuilder.outputResolver.records,
            patch,
            pianorolls,
            sliders: controls.sliders,
            sourceLocationMap,
            video: videoGraph === null ? null : compileVideoGraph(videoGraph),
            videoPreviews: videoBuilder.getPreviewSites(),
        };
    } catch (error) {
        if (
            (error as NodeJS.ErrnoException | null)?.code ===
            'ERR_SCRIPT_EXECUTION_TIMEOUT'
        ) {
            // The timeout counts wall-clock time, including synchronous host
            // call-outs. When most of the budget went to loading WAV files or
            // preparing SVG drawings, say so — the caches keep everything
            // already loaded, so a re-run makes progress.
            const seconds = executionTimeoutMs / 1000;
            const totalWavMs = wavTimer.totalMs();
            const totalDrawingMs = drawingTimer.totalMs();
            const totalAssetMs = totalWavMs + totalDrawingMs;
            let message: string;
            if (totalAssetMs >= executionTimeoutMs / 2) {
                let what = 'loading WAV files';
                if (totalDrawingMs > 0) {
                    what =
                        totalWavMs > 0
                            ? 'loading WAV files and SVG drawings'
                            : 'loading SVG drawings';
                }
                message = `DSL execution error: Patch script timed out after ${seconds}s, ${(totalAssetMs / 1000).toFixed(1)}s of it ${what} — loaded files stay cached, so run again to continue`;
            } else {
                message = `DSL execution error: Patch script timed out after ${seconds}s — check for infinite loops`;
            }
            throw new Error(message, { cause: error });
        }
        // Errors thrown by code inside the vm are sandbox-realm Error
        // instances, so duck-type on `message` rather than instanceof.
        const message =
            typeof error === 'object' &&
            error !== null &&
            typeof (error as { message?: unknown }).message === 'string'
                ? (error as { message: string }).message
                : null;
        if (message !== null) {
            const located = DSL_LINE_TEXT.test(message)
                ? message
                : message + lineSuffix(errorSourceLocation(error));
            throw new Error(`DSL execution error: ${located}`, {
                cause: error,
            });
        }
        throw error;
    } finally {
        // The spans are baked into module state via ARGUMENT_SPANS_KEY, and
        // patterns play only while the script runs.
        setRunningPatch(null);
        setActiveCycleFactory(null);
    }
}
