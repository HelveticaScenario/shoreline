/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
export function fuzzOptions(defaultRuns: number) {
    const seedEnv = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
    const seed = seedEnv === 'random' ? undefined : Number(seedEnv);
    const path = process.env.SHORELINE_FUZZ_PATH;
    return {
        numRuns: Number(process.env.SHORELINE_FUZZ_RUNS ?? defaultRuns),
        ...(seed === undefined ? {} : { seed }),
        ...(path ? { endOnFailure: true, path } : {}),
    };
}
