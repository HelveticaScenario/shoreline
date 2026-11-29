import { pianorollPattern } from '@modular/core';
import type {
    PianorollConfig,
    PianorollDef,
    PianorollPatternData,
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

/**
 * The pattern a roll of `items` draws, when they are the pitch of one
 * `$cycle` that follows the global clock: its baked notes are then exactly
 * what plays.
 */
function cyclePattern(
    builder: GraphBuilder,
    items: ModuleOutput[],
): PianorollPatternData | null {
    const id = items[0].moduleId;
    const module = builder.getModule(id);
    if (
        module?.moduleType !== '$cycle' ||
        !items.every((o) => o.moduleId === id && o.portName === 'cv')
    ) {
        return null;
    }
    const params = module.params as Record<string, unknown>;
    if (params.playhead !== undefined) {
        return null;
    }
    // The params `deriveLaneCount` already read, so the bake is cached.
    const pattern = pianorollPattern(params);
    return pattern && { ...pattern, loopLength: pattern.loopLength ?? null };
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
        const base = {
            ...settings,
            lanes: pitch.length,
            sourceLocation,
        };
        const options = (history: number): RecordOptions =>
            settings.trace ? { history, trace: true } : { history };
        const pattern =
            config.gate === undefined ? cyclePattern(builder, pitch) : null;
        if (pattern) {
            // The trace spans the loop, so it covers the window's past half.
            return {
                ...base,
                kind: 'pattern',
                moduleId: settings.trace
                    ? record(
                          pitch,
                          options(pattern.loopLength ?? settings.history),
                      )
                    : pitch[0].moduleId,
                pattern,
            };
        }
        const gate =
            (config.gate as PolySignal | undefined) ?? ownGate(builder, pitch);
        const signalOptions = options(settings.history);
        if (gate !== undefined) {
            signalOptions.gate = gate;
        }
        return {
            ...base,
            kind: 'signal',
            moduleId: record(pitch, signalOptions),
            pattern: null,
        };
    });
}
