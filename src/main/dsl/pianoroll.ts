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

/**
 * Output `port` of the module `items` are the pitch of, lane for lane, when
 * it has one of type `outputType` (any type when unset).
 */
function ownOutput(
    builder: GraphBuilder,
    items: ModuleOutput[],
    port: string,
    outputType?: string,
): ModuleOutput[] | undefined {
    const id = items[0].moduleId;
    if (
        !items.every((o) => o.moduleId === id) ||
        items.some((o) => o.portName === port)
    ) {
        return undefined;
    }
    const output = builder
        .schemaOf(id)
        ?.outputs.find(
            (o) =>
                o.name === port &&
                (outputType === undefined || o.outputType === outputType),
        );
    return (
        output && items.map((o) => new ModuleOutput(builder, id, port, o.lane))
    );
}

/** What a `_pianoroll` records besides the pitch. */
export interface RecordOptions {
    gate?: PolySignal;
    velocity?: PolySignal;
    history: number;
    trace?: true;
}

/**
 * Turn the script's `.pianoroll()` calls into the rolls the editor draws.
 * Every roll gets a `_pianoroll` from `record`, which records the notes it
 * plays; a roll of a plain `$cycle` draws the pattern itself and takes only
 * the velocities from what was recorded.
 */
export function resolvePianorolls(
    builder: GraphBuilder,
    requests: PianorollRequest[],
    record: (pitch: ModuleOutput[], options: RecordOptions) => string,
): PianorollDef[] {
    return requests.map(({ items, config, settings, sourceLocation }) => {
        const pitch = items.map((o) => builder.resolvedOutput(o));
        const gate =
            (config.gate as PolySignal | undefined) ??
            ownOutput(builder, pitch, 'gate', 'gate');
        const velocity =
            (config.velocity as PolySignal | undefined) ??
            ownOutput(builder, pitch, 'velocity');
        const pattern =
            config.gate === undefined ? cyclePattern(builder, pitch) : null;
        // A pattern roll's recorder spans a whole loop, so every note in it
        // has been heard once the loop has played through.
        const history = pattern?.loopLength ?? settings.history;
        const options: RecordOptions = { history };
        if (settings.trace) {
            options.trace = true;
        }
        if (gate !== undefined) {
            options.gate = gate;
        }
        if (velocity !== undefined) {
            options.velocity = velocity;
        }
        return {
            ...settings,
            kind: pattern ? 'pattern' : 'signal',
            lanes: pitch.length,
            moduleId: record(pitch, options),
            pattern,
            sourceLocation,
        };
    });
}
