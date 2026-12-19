import * as vm from 'node:vm';
import { expect } from 'vitest';
import { lower as lowerTo } from './spanMapChecks';

/** `source` lowered to run, as the app runs it. */
export function lower(source: string) {
    const lowered = lowerTo(source, 'runtime');
    expect(lowered.validation.diagnostics).toEqual([]);
    return lowered;
}

/** Runs JavaScript as a patch runs, and returns what it logged. */
export function run(
    js: string,
    globals: Record<string, unknown> = {},
): unknown[] {
    const logged: unknown[] = [];
    const context = vm.createContext({
        __sl_slot: (
            _id: string,
            _kind: string,
            _deps: string[],
            fn: () => void,
        ) => fn(),
        __sl_in: (_name: string, fn: () => unknown) => fn(),
        __sl_track: (...args: unknown[]) => {
            logged.push(args);
            return args[1];
        },
        log: (...values: unknown[]) => {
            logged.push(...values);
            return values[0];
        },
        ...globals,
    });
    new vm.Script(`'use strict'; {\n${js}\n}`, {
        filename: 'patch.js',
    }).runInContext(context);
    return logged;
}
