import { deriveLaneCount, pianorollPattern } from '@modular/core';
import type { GrooveTemplate } from '../../shared/dsl/grooveTiming';
import {
    MAX_PIANOROLL_LANES,
    MAX_SHOWN_REPEAT,
    type PianorollConfig,
    type PianorollDef,
    type PianorollPatternData,
} from '../../shared/dsl/pianorollTypes';
import type { PianorollSettings } from './pianorollSettings';
import {
    type GraphBuilder,
    ModuleOutput,
    type PolySignal,
} from './GraphBuilder';

/** A `.pianoroll()` call, resolved once the script has run. */
export interface PianorollRequest {
    items: ModuleOutput[];
    config: PianorollConfig;
    settings: PianorollSettings;
    sourceLocation?: { line: number; column: number };
}

/** A param holding one cable, as the patch stores it. */
interface Cable {
    type: 'cable';
    module: string;
    port: string;
}

function cableOf(param: unknown): Cable | null {
    const value = Array.isArray(param) && param.length === 1 ? param[0] : param;
    return typeof value === 'object' &&
        value !== null &&
        (value as { type?: unknown }).type === 'cable'
        ? (value as Cable)
        : null;
}

/**
 * The groove a `$cycle` follows, when it can be known ahead: the global one
 * unless it takes a `$groove` of its own. Undefined when its groove comes
 * from anything else.
 */
function grooveOf(
    builder: GraphBuilder,
    groove: unknown,
): GrooveTemplate | null | undefined {
    if (groove === undefined) {
        return builder.globalGroove() ?? null;
    }
    const cable = cableOf(groove);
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

/** The gate of the module `items` are the pitch of, when it has one. */
function ownGate(
    builder: GraphBuilder,
    items: ModuleOutput[],
): ModuleOutput[] | undefined {
    const id = items[0].moduleId;
    if (!items.every((o) => o.moduleId === id)) {
        return undefined;
    }
    const gate = builder
        .schemaOf(id)
        ?.outputs.find((o) => o.name === 'gate' && o.outputType === 'gate');
    if (!gate || items.some((o) => o.portName === 'gate')) {
        return undefined;
    }
    return items.map((o) => new ModuleOutput(builder, id, 'gate', o.lane));
}

/** What a `_pianoroll` records besides the pitch. */
export interface RecordOptions {
    gate?: PolySignal;
    history: number;
    trace?: true;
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
    return requests.map(({ items, config, settings, sourceLocation }) => {
        const pitch = items.map((o) => builder.resolvedOutput(o));
        const options = (history: number): RecordOptions =>
            settings.trace ? { history, trace: true } : { history };
        const pattern =
            config.gate === undefined ? cyclePattern(builder, pitch) : null;
        if (pattern) {
            // The trace spans the window's past half.
            const shown =
                pattern.period <= MAX_SHOWN_REPEAT
                    ? pattern.period
                    : settings.history;
            return {
                ...settings,
                kind: 'pattern',
                lanes: pitch.length,
                moduleId: settings.trace
                    ? record(pitch, options(shown))
                    : pitch[0].moduleId,
                pattern,
                sourceLocation,
            };
        }
        const gate =
            (config.gate as PolySignal | undefined) ?? ownGate(builder, pitch);
        const signalOptions = options(settings.history);
        if (gate !== undefined) {
            signalOptions.gate = gate;
        }
        return {
            ...settings,
            kind: 'signal',
            lanes: Math.min(pitch.length, MAX_PIANOROLL_LANES),
            moduleId: record(pitch, signalOptions),
            pattern: null,
            sourceLocation,
        };
    });
}
