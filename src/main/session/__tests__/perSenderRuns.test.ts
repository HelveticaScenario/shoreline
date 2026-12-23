import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
let sim: SessionSim | null = null;

async function start(lines: string[]): Promise<SessionSim> {
    sim = createSessionSim({
        guestPeerIds: ['g1', 'g2'],
        hostPeerId: 'host',
        initialSource: lines.join('\n'),
        schemas,
    });
    await sim.run('host');
    return sim;
}

function edit(peer: string, search: string, replacement: string): void {
    const text = sim!.docText();
    const at = text.indexOf(search);
    expect(at, `"${search}" in ${text}`).toBeGreaterThanOrEqual(0);
    sim!.editAt(peer, at, search.length, replacement);
}

afterEach(() => {
    sim?.dispose();
    sim = null;
});

describe('an update in a shared session', () => {
    it('lands while another performer has a syntax error in the same track', async () => {
        const s = await start(["bass: $saw('c2').lpf(800)"]);
        edit('host', "'c2'", "'d2'");
        edit('g1', '.lpf(800)', '.lpf(');
        const run = await s.run('host');
        expect(run.source).toBe("bass: $saw('d2').lpf(800)");
    });

    it('lands while another performer has a syntax error in another track', async () => {
        const s = await start(["bass: $saw('c2')", "lead: $sine('e4')"]);
        edit('g1', "$saw('c2')", '$saw(');
        edit('host', "'e4'", "'g4'");
        const run = await s.run('host');
        expect(run.source).toContain("bass: $saw('c2')");
        expect(run.source).toContain("lead: $sine('g4')");
    });

    it("is refused with the sender's own syntax error, leaving what plays", async () => {
        const s = await start(["bass: $saw('c2')", "lead: $sine('e4')"]);
        edit('g1', "'e4'", "'g4'");
        edit('host', "$saw('c2')", '$saw(');
        await expect(s.run('host')).rejects.toThrow(/DSL execution error/);
        expect(s.committedSource()).toBe(
            ["bass: $saw('c2')", "lead: $sine('e4')"].join('\n'),
        );
    });

    it("lands a value the sender typed over another performer's edit as typed, while a third has a syntax error", async () => {
        const s = await start([
            "bass: $saw('c2').lpf(800)",
            "lead: $sine('e4')",
        ]);
        edit('g1', "$sine('e4')", '$sine(');
        const at = sim!.docText().indexOf('800');
        sim!.editAt('g2', at, 1, '6');
        sim!.editAt('host', at + 1, 1, '5');
        expect(sim!.docText()).toContain('.lpf(650)');
        const run = await s.run('host');
        expect(run.source).toContain("bass: $saw('c2').lpf(650)");
        expect(run.source).toContain("lead: $sine('e4')");
    });

    it("lands the other performer's edit once they fix their own syntax error", async () => {
        const s = await start(["bass: $saw('c2').lpf(800)"]);
        edit('g1', '.lpf(800)', '.lpf(');
        edit('g1', '.lpf(', '.lpf(600)');
        const run = await s.run('g1');
        expect(run.source).toBe("bass: $saw('c2').lpf(600)");
    });

    it('lands while another performer has an unclosed call at the end of the patch', async () => {
        const s = await start(["bass: $saw('c2')", "kick: $saw('c1').amp(4)"]);
        edit('g1', '(4)', '(');
        edit('host', "'c2'", "'d2'");
        const run = await s.run('host');
        expect(run.source).toContain("bass: $saw('d2')");
        expect(run.source).toContain("kick: $saw('c1').amp(4)");
    });

    it('keeps a mixer edit another performer typed over out of the broken track beside it', async () => {
        const s = await start([
            "bass: $saw('c2').reverb(2)",
            "lead: $sine('e4')",
            "kick: $saw('c1')",
        ]);
        edit('host', '(2)', '(2 +)');
        const lead = s.docText().indexOf('lead:');
        s.hostControlEdit('host', lead, lead, '_');
        edit('host', '_lead', 'lead');
        const run = await s.run('g1');
        expect(run.source).toContain("bass: $saw('c2').reverb(2)");
        expect(run.source).toContain("\nlead: $sine('e4')");
    });

    it('lands an edit made inside text another performer retyped while that performer has a syntax error', async () => {
        const s = await start([
            "bass: $saw('c2').reverb(2)",
            "lead: $sine('e4').hpf(1).lpf(2)",
        ]);
        edit('host', '(2)', '(2 +)');
        edit('host', '.hpf(1).lpf(2)', '.lpf(2).hpf(1)');
        edit('g1', "'e4'", "'g4'");
        const run = await s.run('g1');
        expect(run.source).toContain("bass: $saw('c2').reverb(2)");
        expect(run.source).toContain("lead: $sine('g4')");
    });

    it('lands in a track another performer’s broken line has joined to the one above', async () => {
        const s = await start([
            "bass: $saw('c2').reverb(2)",
            "lead: $sine('e4').amp(3)",
        ]);
        edit('g2', '(3)', '(4)');
        edit('g1', '(2)\nlead', '(2 + lead');
        edit('host', "'e4'", "'g4'");
        const run = await s.run('host');
        expect(run.source).toContain("bass: $saw('c2').reverb(2)");
        expect(run.source).toContain("lead: $sine('g4').amp(3)");
    });

    it('keeps a track that another performer’s broken line has swallowed', async () => {
        const s = await start([
            "bass: $saw('c2')",
            "lead: $sine('e4')",
            "kick: $saw('c1')",
        ]);
        edit('g1', "'c2')\nlead", "'c2' + lead");
        edit('host', "'c1'", "'d1'");
        const run = await s.run('host');
        expect(run.source).toContain("bass: $saw('c2')");
        expect(run.source).toContain("lead: $sine('e4')");
        expect(run.source).toContain("kick: $saw('d1')");
    });

    describe('in a track whose modules another performer moved', () => {
        const MOVED = "bass: $saw('c2').reverb(2).lpf(800)";

        async function startMoved(): Promise<SessionSim> {
            const s = await start(["bass: $saw('c2').lpf(800).reverb(2)"]);
            edit('g1', '.lpf(800).reverb(2)', '.reverb(2).lpf(800)');
            return s;
        }

        it('plays only the edit the sender made after the move', async () => {
            const s = await startMoved();
            edit('host', "'c2'", "'d2'");
            edit('g2', '800', '400');
            expect(s.claimOwners()).toEqual({
                'track:bass::lpf.cutoff': 'g2',
                'track:bass::order': 'g1',
                'track:bass::saw.freq': 'host',
            });
            expect((await s.run('host')).source).toBe(
                "bass: $saw('d2').lpf(800).reverb(2)",
            );
            expect((await s.run('g1')).source).toBe(
                "bass: $saw('d2').reverb(2).lpf(800)",
            );
            expect((await s.run('g2')).source).toBe(s.docText());
            expect(s.claimOwners()).toEqual({});
        });

        it('leaves an edit made before the move with its owner', async () => {
            const s = await start(["bass: $saw('c2').lpf(800).reverb(2)"]);
            edit('host', '800', '400');
            edit('g1', '.lpf(400).reverb(2)', '.reverb(2).lpf(400)');
            expect((await s.run('g1')).source).toBe(MOVED);
            expect((await s.run('host')).source).toBe(s.docText());
        });

        it('leaves a module replaced before the move with its owner', async () => {
            const s = await start([
                "bass: $saw('c2').lpf(800).reverb(2).amp(3)",
            ]);
            edit('host', '.lpf(800)', '.hpf(300)');
            edit('g1', '.reverb(2).amp(3)', '.amp(3).reverb(2)');
            expect((await s.run('g1')).source).toBe(
                "bass: $saw('c2').lpf(800).amp(3).reverb(2)",
            );
            expect((await s.run('host')).source).toBe(s.docText());
        });

        it('leaves the move with its owner when the sender adds or removes a module', async () => {
            const s = await start([
                "bass: $saw('c2').lpf(800).reverb(2).amp(3)",
            ]);
            edit('g1', '.lpf(800).reverb(2)', '.reverb(2).lpf(800)');
            edit('host', '.amp(3)', '');
            edit('host', '.lpf(800)', '.lpf(800).hpf(300)');
            expect((await s.run('host')).source).toBe(
                "bass: $saw('c2').lpf(800).hpf(300).reverb(2)",
            );
            expect(s.claimOwners()).toEqual({ 'track:bass::order': 'g1' });
            expect((await s.run('g1')).source).toBe(s.docText());
        });

        it('gives the order to whoever moves the modules next', async () => {
            const s = await start([
                "bass: $saw('c2').lpf(800).reverb(2).amp(3)",
            ]);
            edit('g1', '.lpf(800).reverb(2)', '.reverb(2).lpf(800)');
            edit('host', '.lpf(800).amp(3)', '.amp(3).lpf(800)');
            expect(s.claimOwners()).toEqual({ 'track:bass::order': 'host' });
            expect((await s.run('g1')).source).toBe(
                "bass: $saw('c2').lpf(800).reverb(2).amp(3)",
            );
            expect((await s.run('host')).source).toBe(s.docText());
        });

        it('ends the move when the modules go back', async () => {
            const s = await startMoved();
            edit('host', '.reverb(2).lpf(800)', '.lpf(800).reverb(2)');
            expect(s.claimOwners()).toEqual({});
        });

        it('leaves the move with its owner across a syntax error', async () => {
            const s = await startMoved();
            edit('g2', '(2)', '(2 +)');
            edit('host', "'c2'", "'d2'");
            expect((await s.run('host')).source).toBe(
                "bass: $saw('d2').lpf(800).reverb(2)",
            );
            edit('g2', '(2 +)', '(2)');
            expect(s.claimOwners()).toEqual({ 'track:bass::order': 'g1' });
        });
    });

    describe('with a value two performers edited in a track that does not parse', () => {
        /** `g1` breaks the track; then each edit replaces text in the cutoff. */
        async function run(
            sender: string,
            edits: [peer: string, search: string, replacement: string][],
        ) {
            const s = await start(["bass: $saw('c2').lpf(800).reverb(2)"]);
            edit('g1', '(2)', '(2 +)');
            for (const args of edits) {
                edit(...args);
            }
            return (await s.run(sender)).source;
        }

        it('plays it as typed for the last to edit it', async () => {
            expect(
                await run('host', [
                    ['g2', '8', '6'],
                    ['host', '600', '650'],
                ]),
            ).toBe("bass: $saw('c2').lpf(650).reverb(2)");
        });

        it('plays a single changed digit as the last editor saw it', async () => {
            const s = await start(["bass: $saw('c2').lpf(800).reverb(2)"]);
            edit('g1', '(2)', '(2 +)');
            const at = s.docText().indexOf('800');
            s.editAt('g2', at, 1, '6');
            s.editAt('host', at + 1, 1, '5');
            expect((await s.run('host')).source).toContain('.lpf(650)');
            expect(s.docText()).toContain('.lpf(650)');
        });

        it('plays a digit deleted from what someone else typed', async () => {
            const s = await start(["bass: $saw('c2').lpf(800).reverb(2)"]);
            edit('g1', '(2)', '(2 +)');
            edit('g2', '800', '1234');
            edit('host', '34', '3');
            expect((await s.run('host')).source).toContain('.lpf(123)');
        });

        it('plays what played before for anyone but the last to edit it', async () => {
            const s = await start(["bass: $saw('c2').lpf(800).reverb(2)"]);
            edit('g1', '(2)', '(2 +)');
            const at = s.docText().indexOf('800');
            s.editAt('host', at + 1, 1, '5');
            s.editAt('g2', at, 1, '6');
            expect((await s.run('host')).source).toBe(
                "bass: $saw('c2').lpf(800).reverb(2)",
            );
        });

        it('never puts a value someone replaced beside the one that replaced it', async () => {
            expect(
                await run('host', [
                    ['g2', "'c2'", "'d2'"],
                    ['host', "'d2'", "'e2'"],
                ]),
            ).toBe("bass: $saw('e2').lpf(800).reverb(2)");
        });

        it('plays an edit beside the operator someone else left unfinished', async () => {
            const s = await start(["bass: $saw('c2').reverb(2)"]);
            s.editAt('g1', s.docText().indexOf('2)') + 1, 0, ' +');
            s.editAt('host', s.docText().indexOf('2 +'), 1, '3');
            expect((await s.run('host')).source).toBe(
                "bass: $saw('c2').reverb(3)",
            );
        });

        it('plays an edit right after the text someone else deleted', async () => {
            const s = await start(["bass: $saw('c2').lpf(800)"]);
            edit('g1', '800)', '');
            s.editAt('host', s.docText().length, 0, '.amp(2)');
            expect((await s.run('host')).source).toBe(
                "bass: $saw('c2').lpf(800).amp(2)",
            );
        });
    });
});
