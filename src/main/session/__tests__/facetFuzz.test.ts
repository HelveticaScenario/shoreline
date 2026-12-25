import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import {
    HOST,
    PEERS,
    brokenTrackNames,
    createModel,
    dirtyUnits,
    ownershipProblems,
    print,
} from './facetFuzzModel';
import { FuzzDriver, opArbitrary, type Op } from './facetFuzzOps';
import { createSessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];

/**
 * The default run is fixed and quick for CI. `SHORELINE_FUZZ_RUNS` raises the
 * run count for a local soak, `SHORELINE_FUZZ_SEED=random` draws a fresh seed,
 * and the `seed` and `path` a failure prints, passed back as
 * `SHORELINE_FUZZ_SEED` and `SHORELINE_FUZZ_PATH`, replay its shrunk case.
 */
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 100);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261219';
const SEED = SEED_ENV === 'random' ? undefined : Number(SEED_ENV);
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** A run commits slot by slot, joining slots with `\n;\n`. */
function slotsOf(source: string | null): string {
    return (source ?? '').split('\n;\n').join('\n');
}

/**
 * After every step: every doc matches the model; the running source holds
 * exactly the units committed so far, so no run carries another peer's
 * pending edit or touches units its sender does not own; every dirty unit is
 * claimed by its last editor, present or gone; and a patch with nothing pending runs as written.
 */
function checkInvariants(driver: FuzzDriver): void {
    const { model, sim } = driver;
    const live = print(model, 'live');
    expect(sim.docText(), 'doc text').toBe(live);
    for (const p of PEERS) {
        if (model.connected.has(p)) {
            expect(sim.peer(p).text.toJSON(), `${p} doc`).toBe(live);
        }
    }
    expect(slotsOf(sim.committedSource()), 'committed source').toBe(
        print(model, 'committed'),
    );
    expect(
        ownershipProblems(model, sim.claimOwners()),
        `claims ${JSON.stringify(sim.claimOwners())}`,
    ).toEqual([]);
    if (dirtyUnits(model).length === 0 && brokenTrackNames(model).size === 0) {
        expect(slotsOf(sim.committedSource()), 'converged').toBe(sim.docText());
    }
}

/** Fixes every broken track, then has every peer rejoin and commit, and the host last. */
async function drain(driver: FuzzDriver): Promise<void> {
    for (const t of driver.model.tracks) {
        if (t.broken) {
            driver.trace.push(driver.fix(t, HOST, '1'));
            checkInvariants(driver);
        }
    }
    for (const p of [...PEERS, HOST]) {
        if (!driver.model.connected.has(p)) {
            driver.trace.push(driver.reconnect(p));
        }
        driver.trace.push(await driver.commit(p));
        checkInvariants(driver);
    }
    expect(driver.sim.claimOwners(), 'claims after drain').toEqual({});
    expect(slotsOf(driver.sim.committedSource()), 'converged after drain').toBe(
        driver.sim.docText(),
    );
}

async function runScenario(ops: readonly Op[]): Promise<void> {
    const model = createModel();
    const sim = createSessionSim({
        guestPeerIds: PEERS.slice(1),
        hostPeerId: HOST,
        initialSource: print(model, 'live'),
        schemas,
        undoCaptureTimeout: Number.MAX_SAFE_INTEGER,
    });
    const driver = new FuzzDriver(sim, model);
    try {
        await sim.run(HOST);
        checkInvariants(driver);
        for (const op of ops) {
            if ((await driver.apply(op)) !== null) {
                checkInvariants(driver);
            }
        }
        await drain(driver);
    } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(
            `${reason}\nafter:\n  ${driver.trace.join('\n  ')}\n${sim.docText()}`,
            { cause: error },
        );
    } finally {
        sim.dispose();
    }
}

describe('multi-peer facet attribution, claims and scoped commits', () => {
    it('keeps every peer edit attributed, every commit scoped, and converges', async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(opArbitrary, { maxLength: 60, size: 'max' }),
                runScenario,
            ),
            {
                numRuns: NUM_RUNS,
                ...(SEED === undefined ? {} : { seed: SEED }),
                ...(PATH ? { endOnFailure: true, path: PATH } : {}),
            },
        );
    }, 600_000);
});
