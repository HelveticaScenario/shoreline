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

describe('facet attribution across peers', () => {
    it('commits a mute/solo prefix exactly as the peer typed it', async () => {
        const s = await start(["bass: $saw('c2').reverb(2)"]);
        edit('g1', "'c2'", "'d2'");
        edit('host', 'bass:', 's_bass:');
        const run = await s.run('host');
        expect(run.source).toBe("s_bass: $saw('c2').reverb(2)");
    });

    it('never hands a disconnected peer’s module removal to a neighbouring edit', async () => {
        const s = await start(["lead: $sine('e4').hpf(300).lpf(800)"]);
        edit('g2', '.hpf(300)', '');
        s.disconnect('g2');
        edit('host', "'e4'", "'g4'");
        edit('host', "'g4'", '');
        edit('host', '$sine()', "$sine('c5')");
        expect(s.claimOwners()).toEqual({ 'track:lead::sine.freq': 'host' });
    });

    it('keeps each peer’s removal of adjacent modules', async () => {
        const s = await start([
            "lead: $sine('e4').reverb(1).hpf(300).lpf(800)",
        ]);
        edit('host', '.reverb(1)', '');
        edit('g1', '.hpf(300)', '');
        expect(s.claimOwners()).toEqual({
            'track:lead::hpf': 'g1',
            'track:lead::reverb': 'host',
        });
    });

    it('keeps other peers’ pending edits when a track breaks and is fixed', async () => {
        const s = await start(["bass: $saw('c2').hpf(1).reverb(2).amp(3)"]);
        edit('g1', '.reverb(2)', '');
        edit('g2', '.amp(3)', '.amp(4)');
        edit('host', '.hpf(1)', '.hpf(');
        edit('host', '.hpf(', '.hpf(1)');
        expect(s.claimOwners()).toEqual({
            'track:bass::amp.factor': 'g2',
            'track:bass::reverb': 'g1',
        });
    });

    it('keeps a facet whose edit was undone while the track was broken with the peer who owned it', async () => {
        const s = await start(["lead: $sine('e4').hpf(300)"]);
        edit('g1', "'e4'", "'g4'");
        edit('host', '(300)', '(300 +)');
        edit('host', "'g4'", "'c5'");
        edit('host', "'c5'", "'g4'");
        edit('host', '(300 +)', '(300)');
        expect(s.claimOwners()).toEqual({ 'track:lead::sine.freq': 'g1' });
    });

    it('lets nobody inherit an edit a peer made to a broken track before disconnecting', async () => {
        const s = await start(["bass: $saw('c2').reverb(2)"]);
        edit('host', 'bass:', 's_bass:');
        s.takeover('host', 'track:bass');
        edit('host', '(2)', '(2 +)');
        edit('g1', "'c2'", "'d2'");
        edit('g2', 's_bass:', 's__bass:');
        s.disconnect('g1');
        s.disconnect('g2');
        edit('host', '(2 +)', '(1)');
        expect(s.claimOwners()).toEqual({
            'track:bass::reverb.amount': 'host',
        });
    });

    it('leaves the next track’s edits with their author when a track is taken over or released', async () => {
        const s = await start([
            "lead: $sine('e4').hpf(300)",
            'kick: $tr808.kick($`x ~ x ~`).amp(4)',
        ]);
        edit('host', '(4)', '(4 +)');
        edit('host', 'kick:', 's__kick:');
        edit('host', 's__kick:', '_kick:');
        edit('g1', '.hpf(300)', '');
        s.release('g1', 'track:lead::hpf');
        s.takeover('g1', 'track:lead');
        edit('host', '(4 +)', '(1)');
        expect(s.claimOwners()).toEqual({
            'track:kick::amp.factor': 'host',
            'track:kick::state': 'host',
            'track:lead': 'g1',
        });
    });

    it.each(['', '.amp(4)'])(
        'gives a module deleted one keystroke at a time to the peer who deleted it (before "%s")',
        async (after) => {
            const s = await start([
                `keys: $saw('c').reverb(4).lpf(800)${after}`,
            ]);
            const at = s.docText().indexOf('.lpf(800)');
            for (let left = '.lpf(800)'.length; left > 0; left--) {
                s.editAt('g1', at + left - 1, 1, '');
            }
            edit('host', "'c'", "'d'");
            expect(s.claimOwners()).toEqual({
                'track:keys::lpf': 'g1',
                'track:keys::saw.freq': 'host',
            });
            const run = await s.run('host');
            expect(run.source).toBe(
                `keys: $saw('d').reverb(4).lpf(800)${after}`,
            );
        },
    );
});
