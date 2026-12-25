import type { PatchLocation } from '@shoreline/lang';
import {
    DEFAULT_PIANOROLL_HISTORY,
    deriveLaneCount,
    MAX_PIANOROLL_LANES,
    MAX_SHOWN_REPEAT,
    MIN_PIANOROLL_HISTORY,
    pianorollPattern,
} from '@modular/core';
import { type GrooveTemplate, gridOf } from '../../shared/dsl/grooveTiming';
import type {
    PianorollDef,
    PianorollPatternData,
} from '../../shared/dsl/pianorollTypes';
import { isCableRef } from '../patchSimilarityRemap';
import { lineSuffix } from './captureSourceLocation';
import type { PianorollSettings } from './pianorollSettings';
import {
    type GraphBuilder,
    ModuleOutput,
    type PolySignal,
} from './GraphBuilder';

/**
 * Most repeats a pattern roll draws in one window; a denser window (such as a
 * tiny ribbon viewed over many bars) records what plays instead.
 */
const MAX_PATTERN_LAPS = 256;

/** A `.pianoroll()` call, resolved once the script has run. */
export interface PianorollRequest {
    binding?: string | null;
    items: ModuleOutput[];
    gate: unknown;
    settings: PianorollSettings;
    sourceLocation?: PatchLocation;
}

/**
 * The groove a `$cycle` follows, when it can be known ahead: the global one
 * unless it passes `0` (straight) or a `$groove` of its own. Undefined when
 * its groove comes from anything else, or from a `$groove` with a playhead
 * of its own.
 */
function grooveOf(
    builder: GraphBuilder,
    groove: unknown,
): GrooveTemplate | null | undefined {
    if (groove === undefined) {
        return builder.globalGroove() ?? null;
    }
    const single =
        Array.isArray(groove) && groove.length === 1 ? groove[0] : groove;
    if (single === 0) {
        return null;
    }
    const cable = isCableRef(single) ? single : null;
    const source = cable && builder.getModule(cable.module);
    if (
        source?.moduleType !== '$groove' ||
        cable?.port !== 'offset' ||
        (source.params as { playhead?: unknown }).playhead !== undefined
    ) {
        return undefined;
    }
    return (source.params as { template: GrooveTemplate }).template;
}

/**
 * The pattern a roll of `items` draws, when they are every voice of one
 * `$cycle`, in order, that follows the global clock and a groove known
 * ahead: its baked notes are then what plays.
 */
function cyclePattern(
    builder: GraphBuilder,
    items: ModuleOutput[],
): PianorollPatternData | null {
    const id = items[0].moduleId;
    const module = builder.getModule(id);
    if (module?.moduleType !== '$cycle') {
        return null;
    }
    const params = module.params as Record<string, unknown>;
    const lanes = deriveLaneCount('$cycle', params).laneCount;
    const everyVoice =
        params.lanes === undefined &&
        items.length === lanes &&
        items.every(
            (o, i) => o.moduleId === id && o.portName === 'cv' && o.lane === i,
        );
    const groove = grooveOf(builder, params.groove);
    if (!everyVoice || params.playhead !== undefined || groove === undefined) {
        return null;
    }
    // The params `deriveLaneCount` already read, so the bake is cached.
    const pattern = pianorollPattern(params);
    return pattern && { ...pattern, groove };
}

/**
 * The gate of the module each of `items` is the pitch of, lane for lane, when
 * every one of those modules has a gate.
 */
function ownGate(
    builder: GraphBuilder,
    items: ModuleOutput[],
): ModuleOutput[] | undefined {
    const gates = items.map((o) =>
        o.portName !== 'gate' &&
        builder
            .schemaOf(o.moduleId)
            ?.outputs.some((g) => g.name === 'gate' && g.outputType === 'gate')
            ? new ModuleOutput(builder, o.moduleId, 'gate', o.lane)
            : undefined,
    );
    return gates.every((g) => g !== undefined) ? gates : undefined;
}

/** What a `_pianoroll` records besides the pitch. */
export interface RecordOptions {
    gate?: PolySignal;
    history: number;
    trace?: true;
    notes?: false;
}

/**
 * Turn the script's `.pianoroll()` calls into the rolls the editor draws.
 * A roll of a plain `$cycle` reads the pattern itself, and gets a
 * `_pianoroll` from `record` only to trace its pitch; any other gets one to
 * record the notes it plays.
 */
export function resolvePianorolls(
    builder: GraphBuilder,
    requests: PianorollRequest[],
    record: (pitch: ModuleOutput[], options: RecordOptions) => string,
): PianorollDef[] {
    return requests.map(
        ({ binding, items, gate: explicitGate, settings, sourceLocation }) => {
            const pitch = items.map((o) => builder.resolvedOutput(o));
            // Built after the script has run, so an error names the call's line.
            const recorder = (
                voices: ModuleOutput[],
                options: RecordOptions,
            ) => {
                try {
                    return builder.withBinding(binding ?? null, () =>
                        record(voices, options),
                    );
                } catch (error) {
                    throw new Error(
                        `.pianoroll: ${(error as Error).message}${lineSuffix(sourceLocation)}`,
                        { cause: error },
                    );
                }
            };
            const pattern =
                explicitGate === undefined
                    ? cyclePattern(builder, pitch)
                    : null;
            if (pattern) {
                const history =
                    settings.history ??
                    (pattern.period >= MIN_PIANOROLL_HISTORY &&
                    pattern.period <= MAX_SHOWN_REPEAT
                        ? pattern.period
                        : DEFAULT_PIANOROLL_HISTORY);
                const longestNote = pattern.notes.reduce(
                    (l, n) => Math.max(l, n.end - n.start),
                    0,
                );
                const longestChord = pattern.chords.reduce(
                    (l, c) => Math.max(l, c.end - c.start),
                    0,
                );
                const grid = pattern.groove ? gridOf(pattern.groove) : 0;
                const reach = pattern.groove
                    ? grid > 0
                        ? 1 / grid
                        : Infinity
                    : 0;
                const lapSpan =
                    history + Math.max(longestNote, longestChord) + 2 * reach;
                if (lapSpan / pattern.period <= MAX_PATTERN_LAPS) {
                    // The trace spans the window's past half, and stops where
                    // the sequencer's gate does.
                    const trace = (): string => {
                        const traced = pitch.slice(0, MAX_PIANOROLL_LANES);
                        return recorder(traced, {
                            gate: ownGate(builder, traced),
                            history: Math.max(
                                MIN_PIANOROLL_HISTORY,
                                history / 2,
                            ),
                            notes: false,
                            trace: true,
                        });
                    };
                    return {
                        ...settings,
                        history,
                        kind: 'pattern',
                        lanes: pitch.length,
                        moduleId: settings.trace ? trace() : pitch[0].moduleId,
                        pattern,
                        sourceLocation,
                    };
                }
            }
            const history = settings.history ?? DEFAULT_PIANOROLL_HISTORY;
            const voices = pitch.slice(0, MAX_PIANOROLL_LANES);
            const gate =
                (explicitGate as PolySignal | undefined) ??
                ownGate(builder, voices);
            const options: RecordOptions = { history };
            if (gate !== undefined) {
                options.gate = gate;
            }
            if (settings.trace) {
                options.trace = true;
            }
            return {
                ...settings,
                history,
                kind: 'signal',
                lanes: voices.length,
                moduleId: recorder(voices, options),
                pattern: null,
                sourceLocation,
            };
        },
    );
}
