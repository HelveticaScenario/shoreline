/**
 * What module calls and the chain methods of collections read at each call
 * site, and the channels they give.
 */
import type { AssetArguments } from './assetArguments';
import type { Channels } from './channels';
import type { OutputClass, ResolvableOutput } from './outputResolutionRule';

/** What a module call's params are named and which read signals. */
export interface ModuleSiteInfo {
    positional: string[];
    /** Input class of every signal-taking param. */
    inputs: Record<string, OutputClass>;
    /** Whether the module is a chain method of collections. */
    chainable: boolean;
    /** How the module's lanes carry stereo (`ModuleSchema.stereo`). */
    stereo: 'lift' | 'mono' | 'stereo' | 'derived';
    /** The inputs that fold a stereo signal to mono. */
    folds: string[];
    /** The `$buffer` params whose channels the module lifts with, as with an input. */
    buffers: string[];
    /** Outputs that carry one value per lane, mono whatever the module is. */
    monoOutputs: string[];
}

/**
 * What a global gives: its channels, or `collection` for a builder whose
 * lanes are its arguments (`$c`).
 */
type GlobalChannels = Channels | 'collection';

/**
 * Methods on an output or collection that read it, and the signals among
 * their arguments, as `cv`. Each lists the fields of its options object that
 * read another class.
 */
type ChainMethods = Readonly<
    Record<string, Readonly<Record<string, OutputClass>>>
>;

/**
 * `pipe` and `pipeMix` are absent: they run user code, whose own calls are
 * separate call sites.
 */
export const CHAIN_METHODS: ChainMethods = {
    pianoroll: { gate: 'gate' },
    range: {},
    scope: {},
    track: {},
    wet: {},
};

/**
 * Chain methods that read no single output of their receiver: `scope` draws
 * the output its receiver is first resolved to elsewhere, and `pianoroll`
 * reads a sequencer whole, its pattern or its pitch and gate.
 */
export const FOLLOWS_RECEIVER: ReadonlySet<string> = new Set([
    'scope',
    'pianoroll',
]);

/** A module the DSL builds from others; its docs say whether it chains. */
export type BuiltSiteInfo = Omit<ModuleSiteInfo, 'chainable'>;

/** `$delay(input, time, { feedback })`. */
export const DELAY_SITE: BuiltSiteInfo = {
    buffers: [],
    monoOutputs: [],
    folds: [],
    inputs: { feedback: 'cv', input: 'cv', time: 'cv' },
    positional: ['input', 'time'],
    stereo: 'lift',
};

/** `$super(freq, cb, { detune, width })`: a stereo unison stack of `cb`'s voice. */
export const SUPER_SITE: BuiltSiteInfo = {
    buffers: [],
    folds: [],
    inputs: { detune: 'cv', freq: 'pitch', width: 'cv' },
    monoOutputs: [],
    positional: ['freq', 'cb'],
    stereo: 'stereo',
};

/** `$grid(steps, options)`: a `$cycle` playing its steps, which takes no signal. */
export const GRID_SITE: BuiltSiteInfo = {
    buffers: [],
    folds: [],
    inputs: {},
    monoOutputs: [],
    positional: ['steps', 'options'],
    stereo: 'mono',
};

/** `$cross(count, playhead, range)`: keyframes of constants, played by `playhead`. */
export const CROSS_SITE: ModuleSiteInfo = {
    buffers: [],
    chainable: false,
    folds: [],
    inputs: { playhead: 'cv' },
    monoOutputs: [],
    positional: ['count', 'playhead', 'range', 'curve'],
    stereo: 'lift',
};

/** Members of a type, by its qualified name, that are mono whatever the value they hang off carries. */
export const MONO_MEMBERS: Readonly<Record<string, readonly string[]>> = {
    // A tap's controls follow the track's fader, pan and mute, not its audio.
    TrackTap: ['active', 'level', 'panning'],
    VideoFile: ['_playhead'],
};

/**
 * The globals that are signals or make them without being a module call.
 * Patterns and panel controls are mono; `$input` pairs device channels.
 */
export const GLOBAL_CHANNELS: Readonly<Record<string, GlobalChannels>> = {
    $: 'mono',
    $arrange: 'mono',
    $btn: 'mono',
    $c: 'collection',
    $clock: 'mono',
    $input: 'stereo',
    $inputMono: 'mono',
    $r: 'collection',
    $slider: 'mono',
    $toggleBtn: 'mono',
};

/** What module schemas say of the DSL's calls. */
export interface SignalSiteTables {
    /** Outputs of each root type, keyed by its qualified type name. */
    roots: Record<string, ResolvableOutput[]>;
    /** Module calls, keyed by dotted call name (`$tr808.kick`). */
    modules: Record<string, ModuleSiteInfo>;
    /** The file kind of each positional argument of the calls that take files. */
    assets: AssetArguments;
}
