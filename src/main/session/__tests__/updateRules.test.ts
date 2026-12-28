import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const PATCH = ["bass: $saw('c2').lpf(800)", "lead: $sine('e4')"];

let sim: SessionSim;
/** Called once while the next run is checked. */
let meanwhile: (() => void) | null = null;

async function start(lines: string[] = PATCH): Promise<void> {
    sim = createSessionSim({
        guestPeerIds: ['ana', 'fred'],
        hostPeerId: 'host',
        initialSource: lines.join('\n'),
        schemas,
        whileValidating: () => {
            const now = meanwhile;
            meanwhile = null;
            now?.();
        },
    });
    await sim.run('host');
}

function edit(peer: string, search: string, replacement: string): void {
    const text = sim.docText();
    const at = text.indexOf(search);
    expect(at, `"${search}" in ${text}`).toBeGreaterThanOrEqual(0);
    sim.editAt(peer, at, search.length, replacement);
}

const append = (peer: string, line: string) =>
    sim.editAt(peer, sim.docText().length, 0, `\n${line}`);

const playing = () => sim.committedSource()!.split('\n').sort();

afterEach(() => {
    vi.useRealTimers();
    sim.dispose();
    meanwhile = null;
});

describe("an update that uses someone else's edit", () => {
    const CUTOFF = { peerId: 'fred', statement: 'cutoff' };
    const share = () => {
        edit('fred', 'bass:', 'const cutoff = 400\nbass:');
        edit('ana', '800', 'cutoff');
    };

    it('is held back, naming the edit and whose it is', async () => {
        await start();
        share();
        expect(await sim.ask('ana')).toEqual({
            edits: [CUTOFF],
            isUnfinished: false,
            kind: 'needs',
        });
        expect(playing()).toEqual(PATCH);
        expect(sim.claimOwners()['const:cutoff']).toBe('fred');
    });

    it('plays with that edit once asked to, and leaves the rest of theirs', async () => {
        await start();
        share();
        edit('fred', "'e4'", "'g4'");
        await sim.ask('ana', 'Immediate', [CUTOFF]);
        expect(playing()).toEqual([
            "bass: $saw('c2').lpf(cutoff)",
            'const cutoff = 400',
            "lead: $sine('e4')",
        ]);
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'fred' });
    });

    it('plays that edit as it was at the press, and what follows stays theirs', async () => {
        await start();
        share();
        meanwhile = () => edit('fred', '400', '500');
        await sim.ask('ana', 'Immediate', [CUTOFF]);
        expect(playing()).toContain('const cutoff = 400');
        expect(Object.values(sim.claimOwners())).toEqual(['fred']);
        await sim.run('fred');
        expect(playing()).toContain('const cutoff = 500');
        expect(sim.claimOwners()).toEqual({});
    });

    it('is held back again by an edit it came to need since', async () => {
        await start();
        share();
        edit('host', 'const cutoff', 'const base = 2\nconst cutoff');
        edit('fred', '= 400', '= base * 200');
        expect(await sim.ask('ana', 'Immediate', [CUTOFF])).toEqual({
            edits: [CUTOFF, { peerId: 'host', statement: 'base' }],
            isUnfinished: false,
            kind: 'needs',
        });
        expect(playing()).toEqual(PATCH);
    });

    it.each([
        ['up', 1],
        ['down', 3],
    ])('is asked for the rest of a track moved %s', async (__, to) => {
        const [bass, lead] = PATCH;
        const kick = "kick: $pulse('g2')";
        const patch = [bass, lead, 'hat: $noise()'];
        patch.splice(to === 1 ? 3 : 1, 0, kick);
        await start(patch);
        edit('fred', `\n${kick}`, '');
        const left = sim.docText().split('\n');
        edit('fred', left[to - 1], `${left[to - 1]}\n${kick}`);
        // Another edit of theirs, right where the track was.
        const above = patch[patch.indexOf(kick) - 1];
        edit('fred', above, `${above}.hpf(1)`);
        edit('ana', "'g2'", "'d2'");
        const edits = [{ peerId: 'fred', statement: 'kick' }];
        expect(await sim.ask('ana')).toMatchObject({ edits, kind: 'needs' });
        await sim.ask('ana', 'Immediate', edits);
        const now = [bass, lead, 'hat: $noise()'];
        now.splice(to, 0, kick.replace('g2', 'd2'));
        expect(sim.committedSource()).toBe(now.join('\n'));
    });

    it('stays held back while that edit is unfinished', async () => {
        await start();
        share();
        edit('fred', '= 400', '=');
        for (const accepted of [[], [CUTOFF]]) {
            expect(await sim.ask('ana', 'Immediate', accepted)).toMatchObject({
                isUnfinished: true,
                kind: 'needs',
            });
        }
        expect(playing()).toEqual(PATCH);
    });

    it('stays held back only by code it uses that cannot be read', async () => {
        await start();
        share();
        edit('fred', "$sine('e4')", "$sine('e4' 5)");
        expect(await sim.ask('ana')).toMatchObject({ isUnfinished: false });
        edit('fred', '= 400', '= 400 5');
        expect(await sim.ask('ana')).toMatchObject({ isUnfinished: true });
        edit('fred', '= 400 5', '= 400');
        await sim.ask('ana', 'Immediate', [CUTOFF]);
        expect(playing()).toEqual([
            "bass: $saw('c2').lpf(cutoff)",
            'const cutoff = 400',
            "lead: $sine('e4')",
        ]);
        expect(sim.docText()).toContain("$sine('e4' 5)");
    });

    it('plays the value that is playing when only a new value is theirs', async () => {
        await start(['const cutoff = 800', "bass: $saw('c2')"]);
        edit('fred', '800', '400');
        edit('ana', "$saw('c2')", "$saw('c2').lpf(cutoff)");
        await sim.run('ana');
        expect(playing()).toEqual([
            "bass: $saw('c2').lpf(cutoff)",
            'const cutoff = 800',
        ]);
        expect(Object.values(sim.claimOwners())).toEqual(['fred']);
    });
});

describe('an edit that an update asks for', () => {
    const [bass, lead] = PATCH;

    it('is named by the track that it deletes', async () => {
        await start([...PATCH, "pad: $pulse('g3')"]);
        edit('fred', `\n${lead}`, '');
        for (let at = bass.length; at >= 0; at--) {
            sim.editAt('ana', at, 1, '');
        }
        expect(await sim.ask('ana')).toMatchObject({
            edits: [{ peerId: 'fred', statement: 'lead' }],
            kind: 'needs',
        });
    });

    it('is named by the track whose comment mark it takes out', async () => {
        await start([`// ${bass}`, lead]);
        edit('fred', '// ', '');
        edit('ana', '800', '900');
        const edits = [{ peerId: 'fred', statement: 'bass' }];
        expect(await sim.ask('ana')).toMatchObject({ edits, kind: 'needs' });
        await sim.ask('ana', 'Immediate', edits);
        expect(playing()).toEqual([bass.replace('800', '900'), lead]);
    });

    it('is named by that track once it is deleted', async () => {
        await start([`// ${bass}`, lead]);
        edit('fred', '// ', '');
        edit('ana', `${bass}\n`, '');
        expect(await sim.ask('ana')).toMatchObject({
            edits: [{ peerId: 'fred', statement: 'bass' }],
            kind: 'needs',
        });
    });
});

describe('code that has never played', () => {
    it('is one claim, of whoever edited it last', async () => {
        await start();
        append('fred', "pad: $saw('c3').lpf(300)");
        edit('ana', '300', '600');
        expect(sim.claimOwners()).toEqual({ 'track:pad': 'ana' });
        await sim.run('fred');
        expect(playing()).toEqual(PATCH);
        await sim.run('ana');
        expect(playing()).toContain("pad: $saw('c3').lpf(600)");
    });

    it('is one claim as a new module in a track that plays', async () => {
        await start();
        edit('fred', '.lpf(800)', '.lpf(800).hpf(100)');
        edit('ana', '100', '200');
        expect(Object.values(sim.claimOwners())).toEqual(['ana']);
        await sim.run('fred');
        expect(playing()).toEqual(PATCH);
        await sim.run('ana');
        expect(playing()).toContain("bass: $saw('c2').lpf(800).hpf(200)");
    });

    it('goes back to its author past an update that changes nothing', async () => {
        await start();
        edit('fred', '.lpf(800)', '.lpf(800).hpf(100)');
        edit('ana', '100', '200');
        await sim.run('fred');
        edit('ana', '200', '100');
        expect(Object.values(sim.claimOwners())).toEqual(['fred']);
    });
});

describe('several performers', () => {
    it('can update at the same moment, each getting their own edits', async () => {
        await start();
        edit('ana', "'c2'", "'d2'");
        edit('fred', "'e4'", "'g4'");
        const results = await Promise.all([sim.run('ana'), sim.run('fred')]);
        expect(results.map(({ senderId }) => senderId)).toEqual([
            'ana',
            'fred',
        ]);
        expect(playing()).toEqual([
            "bass: $saw('d2').lpf(800)",
            "lead: $sine('g4')",
        ]);
        expect(sim.claimOwners()).toEqual({});
    });

    it.each(['', '\n'])(
        'change a line that someone types in front of, with %j at the end',
        async (last) => {
            const [bass, lead] = PATCH;
            await start([bass, lead + last]);
            edit('ana', 'lead:', 'pad: $trlead:');
            edit('fred', "'e4'", "'g4'");
            edit('ana', '$trlead:', "$tri('a3')\nlead:");
            const own = `${bass}\n${lead.replace('e4', 'g4')}${last}`;
            await sim.run('fred');
            expect(sim.committedSource()).toBe(own);
            await sim.run('ana');
            expect(sim.committedSource()).toBe(
                own.replace('lead:', "pad: $tri('a3')\nlead:"),
            );
        },
    );

    it('leave unfinished code as typed, and only whoever typed it waits', async () => {
        await start();
        edit('fred', "'e4')", "'e4'");
        edit('ana', "'c2'", "'d2'");
        const text = "bass: $saw('d2').lpf(800)\nlead: $sine('e4'";
        await expect(sim.run('fred')).rejects.toThrow(
            /not finished \(line 2\)/,
        );
        await sim.run('ana');
        expect(playing()).toEqual([
            "bass: $saw('d2').lpf(800)",
            "lead: $sine('e4')",
        ]);
        expect(sim.docText()).toBe(text);
    });

    it('wait for no one whose code cannot be read, and none of it is lost', async () => {
        await start([
            "bass: $saw('c2').lpf(800)",
            "lead: $sine('e4')",
            'pad: 1 + 2',
        ]);
        vi.useFakeTimers();
        edit('ana', '1 + 2', '1  2');
        edit('fred', "'e4')", "'e4' 5)");
        edit('host', "'c2'", "'d2'");
        vi.advanceTimersByTime(2000);
        vi.useRealTimers();
        expect(sim.docText()).toBe(
            "bass: $saw('d2').lpf(800)\nlead: $sine('e4' 5)\npad: 1  2",
        );
        await sim.run('host');
        expect(playing()).toEqual([
            "bass: $saw('d2').lpf(800)",
            "lead: $sine('e4')",
            'pad: 1 + 2',
        ]);
        await expect(sim.run('ana')).rejects.toThrow('not finished (line 3)');
        await expect(sim.run('fred')).rejects.toThrow('not finished (line 2)');
        edit('ana', '1  2', '1 * 2');
        await sim.run('ana');
        expect(playing()).toContain('pad: 1 * 2');
        expect(playing()).toContain("lead: $sine('e4')");
        expect(sim.docText()).toContain("$sine('e4' 5)");
    });
});
