import vm from 'node:vm';

/**
 * Runs `work`, which calls functions that a patch wrote. After `limitMs` it stops,
 * even in an endless loop, and throws the error of a script that does not finish.
 */
export function runWithin<T>(limitMs: number, work: () => T): T {
    return vm.runInNewContext(
        'work()',
        { work },
        {
            // Named, so that its frame is never taken for one of the patch.
            filename: 'dsl-time-limit.js',
            timeout: Math.max(1, Math.ceil(limitMs)),
        },
    ) as T;
}
