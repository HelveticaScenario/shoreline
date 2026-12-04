import { configDefaults, defineConfig } from 'vitest/config';
import path from 'path';

/** Tests that measure how long something takes. */
const TIMING_TESTS = 'src/**/*.timing.test.ts';

export default defineConfig({
    test: {
        projects: [
            {
                extends: true,
                test: {
                    exclude: [...configDefaults.exclude, TIMING_TESTS],
                    include: [
                        'src/**/*.test.ts',
                        'src/**/*.test.tsx',
                        'crates/modular/__test__/**/*.test.ts',
                    ],
                    name: 'unit',
                },
            },
            {
                extends: true,
                test: {
                    fileParallelism: false,
                    include: [TIMING_TESTS],
                    name: 'timing',
                    // After the other tests, which would slow these down.
                    sequence: { groupOrder: 1 },
                },
            },
        ],
        // Native N-API modules don't work with worker threads
        pool: 'forks',
        forks: {
            singleFork: true,
        },
        testTimeout: 30_000,
        // Transformed rather than loaded by Node, so resetting modules gives a
        // test fresh copies of the editor's process-wide singletons.
        server: { deps: { inline: [/@codingame\//] } },
    },
    resolve: {
        alias: {
            '@modular/core': path.resolve(
                import.meta.dirname,
                'crates/modular',
            ),
            '@shoreline/lang': path.resolve(
                import.meta.dirname,
                'src/lang/index.ts',
            ),
            '@shoreline/prettier-plugin': path.resolve(
                import.meta.dirname,
                'src/lang/prettierPlugin.ts',
            ),
        },
    },
});
