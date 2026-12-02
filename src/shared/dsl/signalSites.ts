/**
 * Shared types for module call-site input classes, channel behaviour, and
 * collection chain methods.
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
export type GlobalChannels = Channels | 'collection';

/**
 * Methods on an output or collection that read it, and the signals among
 * their arguments, as `cv`. Each lists the fields of its options object that
 * read another class.
 */
export type ChainMethods = Readonly<
    Record<string, Readonly<Record<string, OutputClass>>>
>;

/**
 * Chain methods that read no single output of their receiver: `scope` draws
 * the output its receiver is first resolved to elsewhere, and `pianoroll`
 * reads a sequencer whole, its pattern or its pitch and gate.
 */
export const FOLLOWS_RECEIVER: ReadonlySet<string> = new Set([
    'scope',
    'pianoroll',
]);

/**
 * Everything about the DSL's call-site input classes and channels; plain data.
 */
export interface SignalSiteTables {
    /** Outputs of each root type, keyed by its qualified type name. */
    roots: Record<string, ResolvableOutput[]>;
    /** Module calls, keyed by dotted call name (`$tr808.kick`). */
    modules: Record<string, ModuleSiteInfo>;
    chainMethods: ChainMethods;
    /** DSL globals that are, or make, signals other than module calls. */
    globals: Record<string, GlobalChannels>;
    /** Qualified type names of values that are always mono, such as patterns. */
    monoTypes: string[];
    /** Members that are mono on a value of each qualified type name. */
    monoMembers: Record<string, string[]>;
    /** The file kind of each positional argument of the calls that take files. */
    assets: AssetArguments;
}
