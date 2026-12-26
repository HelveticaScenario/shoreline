import type { ModuleSchema } from '@modular/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const SONG = "bass: $saw('c2')\nlead: $sine('e4')";
const OTHER = 'other.sl';

let sim: SessionSim;
/** Lets each update go on once it is checked, or fails it, in turn. */
let checks: PromiseWithResolvers<void>[];

/** Where the updates asked for so far have time to go as far as they can. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
    checks = [];
    sim = createSessionSim({
        guestPeerIds: ['ana', 'ben', 'cat'],
        hostPeerId: 'host',
        initialSource: SONG,
        otherFiles: { [OTHER]: "kick: $saw('c1')" },
        schemas,
        whileValidating: () => {
            const check = Promise.withResolvers<void>();
            checks.push(check);
            return check.promise;
        },
    });
});

afterEach(() => sim.dispose());

function edit(peer: string, search: string, replacement: string): void {
    const at = sim.docText().indexOf(search);
    expect(at).not.toBe(-1);
    sim.editAt(peer, at, search.length, replacement);
}

async function press(peer: string, path?: string): Promise<void> {
    sim.ask(peer, 'Immediate', [], path).catch(() => {});
    await settled();
}

/** What plays once the next update in line lands. */
async function land(): Promise<string | null> {
    checks.shift()!.resolve();
    await settled();
    return sim.committedSource();
}

async function fail(): Promise<void> {
    checks.shift()!.reject(new Error('It does not run'));
    await settled();
}

describe('the first update of a file', () => {
    it('leaves what others type while it waits theirs', async () => {
        await press('host', OTHER);
        await press('ana');
        edit('host', "'e4'", "'g4'");
        await land();
        expect(await land()).toBe(SONG);
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'host' });
    });

    it('leaves what its sender types while it waits theirs', async () => {
        await press('ana');
        edit('ana', "'c2'", "'d2'");
        edit('ben', "'e4'", "'g4'");
        expect(await land()).toBe(SONG);
        expect(sim.claimOwners()).toEqual({
            'track:bass::saw.freq': 'ana',
            'track:lead::sine.freq': 'ben',
        });
    });

    it('plays all of the file as it was at the press if one before it fails', async () => {
        await press('ana');
        edit('ben', "'e4'", "'g4'");
        await press('ben');
        edit('cat', "'c2'", "'d2'");
        await fail();
        expect(await land()).toBe("bass: $saw('c2')\nlead: $sine('g4')");
        expect(sim.claimOwners()).toEqual({ 'track:bass::saw.freq': 'cat' });
    });
});

describe('updates that wait for one another', () => {
    it('each add to what plays by then', async () => {
        await press('ana');
        edit('ben', "'e4'", "'g4'");
        await press('ben');
        edit('cat', "'c2'", "'d2'");
        await press('cat');
        await fail();
        await land();
        expect(await land()).toBe("bass: $saw('d2')\nlead: $sine('g4')");
        expect(sim.claimOwners()).toEqual({});
    });

    it('play what their sender had typed at the last press', async () => {
        await press('ana');
        edit('ben', "'e4'", "'g4'");
        await press('ben');
        edit('ana', "'c2'", "'d2'");
        await press('ana');
        await land();
        await land();
        expect(await land()).toBe("bass: $saw('d2')\nlead: $sine('g4')");
    });

    it('play none of what their sender types while they wait', async () => {
        await press('host', OTHER);
        await press('cat');
        await press('ana');
        await land();
        await press('ben');
        edit('ben', "'e4'", "'g4'");
        edit('ben', "'c2'", "'d2'");
        await land();
        await land();
        expect(await land()).toBe(SONG);
        expect(new Set(Object.values(sim.claimOwners()))).toEqual(
            new Set(['ben']),
        );
    });

    it('play all of a file that plays again after another', async () => {
        await press('host');
        await land();
        edit('ben', "'e4'", "'g4'");
        await press('ana', OTHER);
        await press('cat');
        edit('host', "'c2'", "'d2'");
        await press('host');
        await land();
        expect(await land()).toBe("bass: $saw('c2')\nlead: $sine('g4')");
        expect(await land()).toBe("bass: $saw('d2')\nlead: $sine('g4')");
    });
});
