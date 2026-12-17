import type { ModuleSchema } from '@modular/core';
import { deriveLaneCount, noteVoltages } from '@modular/core';
import {
    BaseCollection,
    GraphBuilder,
    Collection,
    CollectionWithRange,
} from './GraphBuilder';
import type { Channels } from '../../shared/dsl/channels';
import type { PatchLocation, RunTableCall, SourceSpan } from '@shoreline/lang';
import {
    chooseOutput,
    elementSlot,
    type OutputClass,
} from '../../shared/dsl/outputResolutionRule';
import './chainMethods';
import { sourceGates } from './gateFrom';
import { ModuleTree, moduleTree } from './moduleTree';
import { outputName } from './outputNames';
import { markRoot, resolvableOutputs } from './outputResolution';
import { processModuleSchema } from './paramsSchema';
import { cycleSettings, isPatternPayload, patternPayload } from './patterns';
import type { PatternPayload } from './miniNotation';
import { attachKitLanes, kitSymbols } from './miniNotation/kit';
import { isSignalGroupLike } from './signalGroups';
import { signalParamsOf } from './signalParams';
import { isDx7VoiceRef } from '../../shared/dx7Voice';
import { captureSourceLocation, runningCallAt } from './captureSourceLocation';

/**
 * Key used for internal metadata field storing argument source spans.
 * Must match modular_core::types::ARGUMENT_SPANS_KEY in Rust.
 */
export const ARGUMENT_SPANS_KEY = '__argument_spans';

/**
 * Type for argument spans attached to module params
 */
export type ArgumentSpans = Record<string, SourceSpan>;

/** A `wav` param value already resolved to the engine's reference. */
function isWavRef(value: unknown): boolean {
    return (
        typeof value === 'object' &&
        value !== null &&
        'type' in value &&
        value.type === 'wav_ref'
    );
}

/**
 * What a `derived` module carries: stereo when a file it plays has two
 * channels, mono when every file's channel count is known, and otherwise
 * unknown.
 */
function fileChannels(files: unknown[]): Channels {
    const counts = files.map((file) =>
        isWavRef(file) ? (file as { channels?: unknown }).channels : undefined,
    );
    if (counts.includes(2)) {
        return 'stereo';
    }
    return counts.length > 0 &&
        counts.every((count) => typeof count === 'number')
        ? 'mono'
        : 'unknown';
}

/**
 * The editor spans of the sources of a pattern in param `paramName`, under
 * the keys the engine reports its highlights by: the param's name for a
 * `$(...)`, and `<param>.<i>` for source `i` of any other pattern, whose
 * flat `argument_spans` follow the engine's per-source order.
 */
function patternArgumentSpans(
    paramName: string,
    value: unknown,
): ArgumentSpans {
    if (!isPatternPayload(value)) {
        return {};
    }
    const { argument_span: single, argument_spans: perSource } = value as {
        argument_span?: SourceSpan;
        argument_spans?: readonly SourceSpan[];
    };
    if (!perSource) {
        return single ? { [paramName]: single } : {};
    }
    return Object.fromEntries(
        perSource.flatMap((span, i) =>
            span.start !== 0 || span.end !== 0
                ? [[`${paramName}.${i}`, span]]
                : [],
        ),
    );
}

/**
 * The spans of the literals given to the `kind` of call at `sourceLocation`.
 * A pattern's `$cycle` runs at the call that built the pattern, so one call
 * site can be asked for either kind.
 */
function callSiteSpans(
    sourceLocation: PatchLocation | undefined,
    kind: RunTableCall['kind'],
): RunTableCall['args'] | undefined {
    const call = runningCallAt(sourceLocation);
    return call?.kind === kind ? call.args : undefined;
}

/** The span of argument `argName` of the pattern-building call at `sourceLocation`. */
export function lookupArgumentSpan(
    sourceLocation: PatchLocation | undefined,
    argName: string,
): SourceSpan | undefined {
    return callSiteSpans(sourceLocation, 'pattern')?.[argName];
}

/**
 * Throw a module-and-line formatted error if any number nested anywhere in
 * `params` is non-finite. The N-API boundary rejects NaN/Infinity with a
 * context-free conversion error, so this must run before any native call
 * (deriveLaneCount) that receives the params.
 */
function assertFiniteNumericParams(
    moduleName: string,
    params: unknown,
    sourceLocation: PatchLocation | undefined,
): void {
    const walk = (value: unknown, path: string): void => {
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) {
                const loc = sourceLocation
                    ? ` at line ${sourceLocation.line}`
                    : '';
                throw new Error(
                    `${moduleName}${loc}: parameter \`${path}\` must be a finite number, got ${value}`,
                );
            }
            return;
        }
        if (Array.isArray(value)) {
            value.forEach((v, i) => walk(v, `${path}[${i}]`));
            return;
        }
        if (typeof value === 'object' && value !== null) {
            for (const [k, v] of Object.entries(value)) {
                walk(v, path === '' ? k : `${path}.${k}`);
            }
        }
    };
    walk(params, '');
}

/**
 * Derive a module's lane count with the guards every caller needs:
 * `assertFiniteNumericParams` first (the N-API boundary rejects NaN/Infinity
 * with a context-free conversion error, so the finite check must precede the
 * native call), then module-and-line formatting for any deserialization
 * errors. Returns the derived lane count, or undefined when the module
 * has no derivation.
 */
export function deriveLaneCountChecked(
    moduleName: string,
    params: unknown,
    sourceLocation: PatchLocation | undefined,
): number | undefined {
    assertFiniteNumericParams(moduleName, params, sourceLocation);
    const deriveResult = deriveLaneCount(moduleName, params);
    if (deriveResult.errors && deriveResult.errors.length > 0) {
        const messages = deriveResult.errors
            .map((e: { message: string }) => e.message)
            .join('; ');
        const loc = sourceLocation ? ` at line ${sourceLocation.line}` : '';
        throw new Error(`${moduleName}${loc}: ${messages}`);
    }
    return deriveResult.laneCount;
}

/** Resolved SVG drawing: the wire `drawing_ref` plus optional viewBox aspect. */
interface ResolvedDrawing {
    ref: { type: 'drawing_ref'; path: string; mtime: number };
    aspect?: number;
}

// Return type for module factories: one output is a collection; several are
// the root collection with every output by name as `_<name>`.
type PolyOutput = Collection | CollectionWithRange;
type MultiOutput = PolyOutput & {
    readonly [output: `_${string}`]: PolyOutput;
};
type ModuleReturn = PolyOutput | MultiOutput;

type FactoryFunction = (...args: any[]) => ModuleReturn;

interface NamespaceTree {
    [key: string]: NamespaceTree | FactoryFunction;
}

/**
 * The voltage of each note of a chord or scale literal (`'c3:M7'`,
 * `'d(dorian)'`), one per lane, or `undefined` for any other value. No other
 * signal string holds `:` or `(`.
 */
function literalNotes(value: unknown): number[] | undefined {
    return typeof value === 'string' && /[:(]/.test(value)
        ? noteVoltages(value)
        : undefined;
}

/** `value` with each chord or scale literal in it, alone or in an array, spread into its notes. */
export function spreadNoteLiterals(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.flatMap((v) => literalNotes(v) ?? [v]);
    }
    return literalNotes(value) ?? value;
}

/** `tree` as the object a patch reads its names from. */
function namespaceObject(tree: ModuleTree<FactoryFunction>): NamespaceTree {
    return Object.fromEntries(
        [...tree].map(([name, value]) => [
            name,
            value instanceof ModuleTree ? namespaceObject(value) : value,
        ]),
    );
}

/**
 * DSL Context holds the builder and provides factory functions
 */
export class DSLContext {
    readonly namespaceTree: NamespaceTree;
    private builder: GraphBuilder;
    private resolveWav: (module: string, path: unknown) => unknown = (
        module,
    ) => {
        throw new Error(`${module}: WAV loading is not available`);
    };
    private resolveDrawing: (
        module: string,
        path: unknown,
        blend?: boolean,
    ) => ResolvedDrawing = (module) => {
        throw new Error(`${module}: drawing loading is not available`);
    };
    private resolveDx7Voice: (module: string, value: unknown) => unknown = (
        module,
    ) => {
        throw new Error(`${module}: .syx loading is not available`);
    };

    constructor(schemas: ModuleSchema[], dialect: 'sl' | 'sl2' = 'sl') {
        this.builder = new GraphBuilder(schemas, dialect);

        const factories = new Map(
            schemas.map((schema) => [schema.name, this.createFactory(schema)]),
        );
        // GraphBuilder methods like `.range()` call factories.
        this.builder.setFactoryRegistry(factories);
        this.namespaceTree = namespaceObject(moduleTree(factories));
    }

    /**
     * Sets how a `wav` param's path becomes the engine's reference to the
     * decoded file; `module` names the module in errors.
     */
    setWavResolver(resolve: (module: string, path: unknown) => unknown): void {
        this.resolveWav = resolve;
    }

    /**
     * Sets how a drawing param's path becomes the engine's reference;
     * `module` names the module in errors. `blend` is true when the module
     * needs pairwise morph tables built for blended playback.
     */
    setDrawingResolver(
        resolve: (
            module: string,
            path: unknown,
            blend?: boolean,
        ) => ResolvedDrawing,
    ): void {
        this.resolveDrawing = resolve;
    }

    /**
     * Sets how a DX7 `voice` param's `.syx` path and `#name` become the
     * voice's bytes; `module` names the module in errors.
     */
    setDx7VoiceResolver(
        resolve: (module: string, value: unknown) => unknown,
    ): void {
        this.resolveDx7Voice = resolve;
    }

    /**
     * Prepare a signal param's value for an input of class `inputClass`:
     * resolve every module root in the value itself, array elements, and the
     * contents of a `$gN` group, spread the collections inside an array, and
     * spread each chord or scale literal into its notes. `slot` names the value in
     * resolution records.
     */
    private signalParam(
        value: unknown,
        inputClass: OutputClass,
        slot: string,
        sourceLocation: PatchLocation | undefined,
    ): unknown {
        if (isSignalGroupLike(value)) {
            return {
                ...value,
                signals: this.signalParam(
                    value.signals,
                    inputClass,
                    slot,
                    sourceLocation,
                ),
            };
        }
        const resolve = (v: unknown, s: string): unknown => {
            return this.builder.outputResolver.resolve(
                v,
                inputClass,
                sourceLocation,
                s,
            );
        };
        if (Array.isArray(value)) {
            return value.flatMap((v, i) => {
                const notes = literalNotes(v);
                if (notes) {
                    return notes;
                }
                const resolved = resolve(v, elementSlot(slot, i));
                return resolved instanceof BaseCollection
                    ? resolved.items
                    : [resolved];
            });
        }
        return literalNotes(value) ?? resolve(value, slot);
    }

    /**
     * Create a module factory function that returns outputs directly
     */
    private createFactory(schema: ModuleSchema): FactoryFunction {
        const outputs = schema.outputs || [];
        const rootOutputs = resolvableOutputs(schema);
        const processed = processModuleSchema(schema);
        const wavParamNames = processed.params
            .filter((p) => p.def === 'Wav')
            .map((p) => p.name);
        const drawingParamNames = processed.params
            .filter((p) => p.def === 'Drawing')
            .map((p) => p.name);
        const dx7VoiceParamNames = processed.params
            .filter((p) => p.def === 'Dx7Voice')
            .map((p) => p.name);
        const signalParams = signalParamsOf(schema, processed);
        const signalParamNames = new Set(
            [...signalParams.flat, ...signalParams.nested].map((p) => p.name),
        );
        const gateParams = (schema.signalParams ?? []).flatMap(
            ({ name, gateFrom }) => (gateFrom ? [{ name, gateFrom }] : []),
        );

        return (...args: any[]): ModuleReturn => {
            const sourceLocation = captureSourceLocation();
            const argumentSpans = callSiteSpans(sourceLocation, 'module');
            const positionalArgs = schema.positionalArgs || [];
            const params: Record<string, any> = {};
            let config: any = {};
            let id: string | undefined;

            // Extract positional args
            for (let i = 0; i < positionalArgs.length; i++) {
                if (i < args.length) {
                    params[positionalArgs[i].name] = args[i];
                }
            }

            // A pattern in a param that takes no signal is played by this
            // module, which takes the `$cycle` settings it carries under any
            // its config names.
            for (const { name } of positionalArgs) {
                if (!signalParamNames.has(name)) {
                    Object.assign(params, cycleSettings(params[name]));
                }
            }

            // The remaining arg (if any) is config.
            if (args.length > positionalArgs.length) {
                config = args[positionalArgs.length];
            }

            if (config instanceof BaseCollection) {
                throw new Error(
                    `${schema.name} takes ${positionalArgs.length} positional ` +
                        `argument${positionalArgs.length === 1 ? '' : 's'}; ` +
                        'the one after is its options, not a signal',
                );
            }
            if (config) {
                const { id: configId, ...restConfig } = config;
                if (
                    configId !== undefined &&
                    this.builder.dialect === 'sl2' &&
                    !this.builder.allowsInternalId
                ) {
                    throw new Error(
                        `${schema.name}: explicit \`id\` is not allowed in .sl2; module IDs are derived from their binding`,
                    );
                }
                id = configId;
                // Merge other config params
                for (const key of Object.keys(restConfig)) {
                    params[key] = restConfig[key];
                }
            }

            // A gate the patch leaves out follows its source's `_gate`; one
            // it sets to `undefined` stays unpatched.
            const unsetGates = new Set(
                gateParams
                    .filter(({ name }) => !Object.hasOwn(params, name))
                    .map(({ name }) => name),
            );

            for (const { inputClass, name } of signalParams.flat) {
                params[name] = this.signalParam(
                    params[name],
                    inputClass,
                    name,
                    sourceLocation,
                );
            }
            for (const { gateFrom, name } of gateParams) {
                if (unsetGates.has(name)) {
                    const gates = sourceGates(this.builder, params[gateFrom]);
                    if (gates) {
                        params[name] = gates;
                    }
                }
            }
            for (const { mapper, name } of signalParams.nested) {
                if (params[name] !== undefined) {
                    params[name] = mapper(
                        params[name],
                        name,
                        (value, path, inputClass) =>
                            this.signalParam(
                                value,
                                inputClass,
                                path,
                                sourceLocation,
                            ),
                    );
                }
            }

            // In a param that takes no signal a pattern is the pattern
            // itself, where anywhere else it reads as its `$cycle`.
            for (const [name, value] of Object.entries(params)) {
                if (!signalParamNames.has(name)) {
                    params[name] = patternPayload(value);
                }
            }

            // A `wav` param is a path; the reference the engine reads also
            // carries the file's lane count, so the file loads here.
            for (const name of wavParamNames) {
                if (!isWavRef(params[name])) {
                    params[name] = this.resolveWav(schema.name, params[name]);
                }
            }
            let drawingAspect: number | undefined;
            for (const name of drawingParamNames) {
                const { ref, aspect } = this.resolveDrawing(
                    schema.name,
                    params[name],
                    params.blend === true,
                );
                if (
                    typeof aspect === 'number' &&
                    Number.isFinite(aspect) &&
                    aspect > 0
                ) {
                    drawingAspect = aspect;
                }
                params[name] = ref;
            }
            for (const name of dx7VoiceParamNames) {
                if (!isDx7VoiceRef(params[name])) {
                    params[name] = this.resolveDx7Voice(
                        schema.name,
                        params[name],
                    );
                }
            }

            // A pattern carries the spans of its own source literals, so
            // highlighting follows it through a `const`.
            const mergedArgumentSpans: ArgumentSpans = { ...argumentSpans };
            for (const [paramName, value] of Object.entries(params)) {
                Object.assign(
                    mergedArgumentSpans,
                    patternArgumentSpans(paramName, value),
                );
            }

            // Attach argument spans to params if available
            // This allows Rust-side modules to access source locations for highlighting
            if (Object.keys(mergedArgumentSpans).length > 0) {
                params[ARGUMENT_SPANS_KEY] = mergedArgumentSpans;
            }

            return this.builder.buildModule(
                schema.name,
                id,
                sourceLocation,
                (node): ModuleReturn => {
                    // Set all params
                    for (const [key, value] of Object.entries(params)) {
                        if (value !== undefined) {
                            node._setParam(key, value);
                        }
                    }

                    const channels =
                        schema.stereo === 'mono'
                            ? 'mono'
                            : schema.stereo === 'stereo'
                              ? 'stereo'
                              : schema.stereo === 'derived'
                                ? fileChannels(
                                      wavParamNames.map((name) => params[name]),
                                  )
                                : this.builder.liftedChannelsOf(
                                      Object.values(params),
                                  );
                    this.builder.setModuleChannels(node.id, channels);
                    if (drawingParamNames.length > 0) {
                        this.builder.setDrawingAspect(
                            node.id,
                            drawingAspect ?? 1,
                        );
                    }
                    // The editor reads the channels of a module its file
                    // decides from these, as only a run can tell them.
                    if (sourceLocation && schema.stereo === 'derived') {
                        this.builder.moduleChannelRecords.push({
                            callAnchor: sourceLocation.offset,
                            channels,
                            module: schema.name,
                        });
                    }

                    // Derive lane count from params using Rust-side derivation (backed by LRU cache)
                    // This handles modules with custom derivation logic (like mix, seq)
                    // As well as standard inference from PolySignal inputs
                    const laneCount = deriveLaneCountChecked(
                        schema.name,
                        node.getParamsSnapshot(),
                        sourceLocation,
                    );
                    if (laneCount !== undefined) {
                        node._setDerivedLaneCount(laneCount);
                    }

                    // Return based on output configuration
                    if (outputs.length === 0) {
                        // No outputs - return empty object (shouldn't happen in practice)
                        return {} as MultiOutput;
                    } else if (outputs.length === 1) {
                        return node._output(outputs[0].name);
                    }
                    // Multiple outputs: the root holds every output by name as
                    // `_<name>`, each a separate untagged object. Read as a signal
                    // itself, the root is the output a `cv` input takes.
                    const named: Record<
                        string,
                        Collection | CollectionWithRange
                    > = {};
                    let root: Collection | CollectionWithRange;
                    const cvOutput = chooseOutput(rootOutputs, 'cv');
                    for (const output of outputs) {
                        const name = outputName(output.name);
                        named[name] = node._output(output.name);
                        if (name === cvOutput) {
                            root = node._output(output.name);
                        }
                    }
                    markRoot(root!, {
                        outputs: rootOutputs,
                        values: named,
                    });
                    const kit =
                        schema.name === '$cycle' &&
                        isPatternPayload(params.pattern)
                            ? kitSymbols(params.pattern as PatternPayload)
                            : undefined;
                    if (kit) {
                        attachKitLanes(root!, kit);
                    }
                    return root! as MultiOutput;
                },
            );
        };
    }

    /**
     * Get the builder instance
     */
    getBuilder(): GraphBuilder {
        return this.builder;
    }
}

/**
 * Helper function to convert Hz to V/oct
 * V/oct = log2(Hz / C4) where C4 = 261.6255653005986 Hz
 * Convention: 0V = C4 = MIDI 60 = ~261.626 Hz
 */
const C4_HZ = 261.6255653005986; // 440 / 2^(9/12)

export function hz(frequency: number): number {
    if (frequency <= 0) {
        throw new Error('Frequency must be positive');
    }
    return Math.log2(frequency / C4_HZ);
}

/**
 * Note name to V/oct conversion
 * Supports notes like "c4", "c#4", "db4", etc.
 */
export function note(noteName: string): number {
    const noteRegex = /^([a-g])([#b]?)(-?\d+)?$/i;
    const match = noteName.toLowerCase().match(noteRegex);

    if (!match) {
        throw new Error(`Invalid note name: ${noteName}`);
    }

    const [, noteLetter, accidental, octaveStr] = match;
    const octave = octaveStr ? parseInt(octaveStr, 10) : 3;

    // Map note letters to semitones (C = 0)
    const noteMap: Record<string, number> = {
        a: 9,
        b: 11,
        c: 0,
        d: 2,
        e: 4,
        f: 5,
        g: 7,
    };

    let semitone = noteMap[noteLetter];

    // Apply accidentals
    if (accidental === '#') {
        semitone += 1;
    } else if (accidental === 'b') {
        semitone -= 1;
    }

    // Calculate frequency: C4 = 261.6255653005986 Hz (middle C)
    const semitonesFromC4 = (octave - 4) * 12 + semitone;
    const frequency = C4_HZ * 2 ** (semitonesFromC4 / 12);

    return hz(frequency);
}

/**
 * Convert BPM (beats per minute) to V/oct frequency
 * BPM is tempo, where 1 beat = 1 quarter note
 * At 120 BPM, that's 2 beats per second = 2 Hz
 */
export function bpm(beatsPerMinute: number): number {
    if (beatsPerMinute <= 0) {
        throw new Error('BPM must be positive');
    }
    // Convert BPM to Hz: Hz = BPM / 60
    const frequency = beatsPerMinute / 60;
    return hz(frequency);
}
