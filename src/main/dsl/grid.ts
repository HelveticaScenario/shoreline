/**
 * `$grid`: a step sequencer whose steps a grid controller writes back into
 * the patch. It plays its steps string as `<steps>*stepsPerCycle` through a
 * `$cycle` with the id `$grid-n`, n counting the run's `$grid` calls.
 */
import { gridId } from '../../shared/dsl/gridId';
import { captureSourceLocation } from './captureSourceLocation';
import { lookupArgumentSpan } from './factories';
import { PORT_MAX_LANES } from './GraphBuilder';
import {
    gridPattern,
    MAX_STEPS_PER_CYCLE,
    type GridMode,
} from './miniNotation/steps';
import { registerPattern } from './patterns';

/** The steps per cycle a `$grid` plays when not given. */
export const DEFAULT_STEPS_PER_CYCLE = 16;

export interface GridOptions {
    mode?: GridMode;
    lanes?: number;
    stepsPerCycle?: number;
}

type CycleFactory = (pattern: unknown, options: object) => unknown;

/** The `$grid` of one patch run, playing through that run's `$cycle`. */
export function makeGrid(
    $cycle: CycleFactory,
): (steps?: string, options?: GridOptions) => unknown {
    let count = 0;
    const calls = new Set<number>();
    return (...args: [steps?: unknown, options?: GridOptions]) => {
        const [given, options = {}] = args;
        const id = gridId(++count);
        const location = captureSourceLocation();
        const span = lookupArgumentSpan(location, 'steps');
        if (args.length > 0 && !span) {
            throw new Error(
                "$grid: write its steps as a string, as in $grid('c3 - e3 -'), so the grid can write them back",
            );
        }
        // A grid writes a $grid's steps into its call, so one call is one $grid.
        if (location) {
            if (calls.has(location.offset)) {
                throw new Error(
                    '$grid: this call already made a $grid, and the grid writes each one into its own call: write a $grid call for each',
                );
            }
            calls.add(location.offset);
        }
        const steps = typeof given === 'string' ? given : '';
        if (typeof options !== 'object' || options === null) {
            throw new TypeError(
                "$grid: options must be an object, e.g. { mode: 'kit' }",
            );
        }
        const {
            mode = 'note',
            lanes,
            stepsPerCycle = DEFAULT_STEPS_PER_CYCLE,
        } = options;
        if (mode !== 'note' && mode !== 'kit') {
            throw new Error(
                `$grid: mode is 'note' or 'kit', not ${String(mode)}`,
            );
        }
        if (mode === 'kit' && lanes !== undefined) {
            throw new Error(
                '$grid: a kit-mode $grid plays a lane per kit hit, so leave out lanes',
            );
        }
        if (
            lanes !== undefined &&
            (!Number.isInteger(lanes) || lanes < 1 || lanes > PORT_MAX_LANES)
        ) {
            throw new Error(
                `$grid: lanes is a whole number from 1 to ${PORT_MAX_LANES}, not ${String(lanes)}`,
            );
        }
        if (
            !Number.isInteger(stepsPerCycle) ||
            stepsPerCycle < 1 ||
            stepsPerCycle > MAX_STEPS_PER_CYCLE
        ) {
            throw new Error(
                `$grid: stepsPerCycle is a whole number from 1 to ${MAX_STEPS_PER_CYCLE}, not ${String(stepsPerCycle)}`,
            );
        }
        const pattern = gridPattern(steps, mode, stepsPerCycle, span);
        registerPattern(pattern, pattern, {});
        return $cycle(
            pattern,
            mode === 'note' ? { id, lanes: lanes ?? 1 } : { id },
        );
    };
}
