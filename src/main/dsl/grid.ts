/**
 * `$grid`: a step sequencer whose steps a grid controller writes back into
 * the patch. It plays its `<steps>*N` string, as mini-notation, through a
 * `$cycle` with the id `$grid-n`, n counting the run's `$grid` calls.
 */
import { noteVoltages } from '@modular/core';

import { gridId } from '../../shared/dsl/gridId';
import { captureSourceLocation } from './captureSourceLocation';
import { lookupArgumentSpan } from './factories';
import { PORT_MAX_LANES } from './GraphBuilder';
import { gridPattern, type GridMode } from './miniNotation/steps';
import { registerPattern } from './patterns';

export interface GridOptions {
    mode?: GridMode;
    lanes?: number;
    scale?: string;
    struct?: string;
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
                "$grid: write its steps as a string, as in $grid('<c3 - e3 ->*16'), so the grid can write them back",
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
        const { mode = 'note', lanes, scale, struct } = options;
        if ('stepsPerCycle' in options) {
            throw new Error(
                "$grid: write the steps per cycle in the steps, as in $grid('<c3 - e3 ->*8')",
            );
        }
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
        if (scale !== undefined) {
            if (mode === 'kit') {
                throw new Error(
                    '$grid: a kit-mode $grid plays kit hits, so leave out scale',
                );
            }
            checkScale(scale);
        }
        const structSpan = lookupArgumentSpan(location, 'struct');
        if (struct !== undefined) {
            if (mode === 'kit') {
                throw new Error(
                    '$grid: a kit-mode $grid plays each lane as written, so leave out struct',
                );
            }
            if (typeof struct !== 'string' || (location && !structSpan)) {
                throw new Error(
                    "$grid: write struct as a string, as in { struct: '<x - x x>*8' }, so the grid can write it back",
                );
            }
        }
        const pattern = gridPattern(steps, mode, {
            scale,
            span,
            struct,
            structSpan,
        });
        registerPattern(pattern, pattern, {});
        return $cycle(
            pattern,
            mode === 'note' ? { id, lanes: lanes ?? 1 } : { id },
        );
    };
}

/** Throw unless `scale` names a scale, as in `'c(minor)'`. */
function checkScale(scale: unknown): void {
    const example = "a scale, as in { scale: 'c(minor)' }";
    if (typeof scale !== 'string' || !/\(.*\)\s*$/.test(scale)) {
        throw new Error(`$grid: scale is ${example}, not ${String(scale)}`);
    }
    try {
        noteVoltages(scale);
    } catch (error) {
        throw new Error(
            `$grid: scale is ${example}: ${(error as Error).message}`,
            { cause: error },
        );
    }
}
