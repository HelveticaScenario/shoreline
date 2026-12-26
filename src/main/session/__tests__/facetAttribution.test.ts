import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { computeLiveBufferVisuals } from '../../../renderer/components/monaco/liveSlotStatus';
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
        expect(s.claimOwners()).toEqual({
            'track:lead::hpf': 'g2',
            'track:lead::sine.freq': 'host',
        });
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

    it('keeps each peer’s commented-out neighbour module, in either order', async () => {
        const apf = '  .apfOta(\n    300,\n  )';
        const comp = '  .comp({\n    threshold: 1,\n  })';
        const commented = (block: string) =>
            block
                .replaceAll('  .', '  // .')
                .replaceAll(/^ {2}(?! *\/\/)/gm, '  // ');
        for (const [first, second] of [
            [comp, apf],
            [apf, comp],
        ]) {
            const s = await start(["hat: $saw('c2')", apf, comp, '  .amp(3)']);
            edit('host', first, commented(first));
            edit('g1', second, commented(second));
            expect(s.claimOwners()).toEqual({
                'track:hat::apfOta': first === apf ? 'host' : 'g1',
                'track:hat::comp': first === comp ? 'host' : 'g1',
            });
            s.dispose();
            sim = null;
        }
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

    it('gives a value to whoever typed it last, though someone else had typed the same', async () => {
        const s = await start(["lead: $sine('e4').hpf(300)"]);
        edit('g1', "'e4'", "'g4'");
        edit('host', '(300)', '(300 +)');
        edit('host', "'g4'", "'c5'");
        edit('host', "'c5'", "'g4'");
        edit('host', '(300 +)', '(300)');
        expect(s.claimOwners()).toEqual({ 'track:lead::sine.freq': 'host' });
    });

    it('keeps an edit a peer made to a broken track before disconnecting theirs', async () => {
        const s = await start(["bass: $saw('c2').reverb(2)"]);
        edit('host', '(2)', '(2 +)');
        edit('g1', "'c2'", "'d2'");
        s.disconnect('g1');
        edit('host', '(2 +)', '(1)');
        expect(s.claimOwners()).toEqual({
            'track:bass::reverb.amount': 'host',
            'track:bass::saw.freq': 'g1',
        });
    });

    it('gives a peer who reconnects its pending edits back', async () => {
        const s = await start(["bass: $saw('c2').reverb(2)"]);
        edit('g1', "'c2'", "'d2'");
        s.disconnect('g1');
        edit('host', '(2)', '(3)');
        s.reconnect('g1');
        expect(s.claimOwners()).toEqual({
            'track:bass::reverb.amount': 'host',
            'track:bass::saw.freq': 'g1',
        });
        const run = await s.run('g1');
        expect(run.source).toBe("bass: $saw('d2').reverb(2)");
    });

    it('keeps an absent peer’s edits out of every other peer’s run until it returns', async () => {
        const s = await start(["bass: $saw('c2').reverb(2)"]);
        edit('g1', "'c2'", "'d2'");
        edit('g2', '(2)', '(3)');
        s.disconnect('g1');
        edit('host', 'bass:', '_bass:');
        expect((await s.run('host')).source).toBe(
            "_bass: $saw('c2').reverb(2)",
        );
        // The host has nothing of its own pending here.
        expect((await s.run('host')).source).toBe(
            "_bass: $saw('c2').reverb(2)",
        );
        expect(s.claimOwners()).toEqual({
            'track:bass::reverb.amount': 'g2',
            'track:bass::saw.freq': 'g1',
        });
        s.reconnect('g1');
        expect((await s.run('g1')).source).toBe("_bass: $saw('d2').reverb(2)");
    });

    it('gives an absent peer’s edit to whoever edits it next', async () => {
        const s = await start(["bass: $saw('c2')"]);
        edit('g1', "'c2'", "'d2'");
        s.disconnect('g1');
        edit('host', "'d2'", "'e2'");
        expect(s.claimOwners()).toEqual({ 'track:bass::saw.freq': 'host' });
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

describe('an edit beside others', () => {
    it.each([
        ['[1, 2]', '[8, 9, 1, 2]', '2]', '7]', '])', ']).'],
        ['.lpf(800)', '.lpf(300).lpf(800)', '800', '900', 'gain(2)', 'gain(2'],
    ])(
        'stays with whoever made it while the track does not parse (%s)',
        async (list, longer, value, other, whole, broken) => {
            const s = await start(['a: $saw([1, 2]).lpf(800).gain(2)']);
            edit('g1', list, longer);
            edit('g2', value, other);
            const held = s.claimOwners();
            for (const breaker of ['host', 'g2']) {
                edit(breaker, whole, broken);
                expect(s.claimOwners()).toMatchObject(held);
                edit(breaker, broken, whole);
                expect(s.claimOwners()).toEqual(held);
            }
        },
    );

    it('is nobody’s once it plays, though the track does not parse', async () => {
        const s = await start(['a: $saw([1, 2]).gain(3)']);
        edit('g1', '1', '8');
        edit('g2', 'gain(3)', 'gain(4');
        expect(s.claimOwners()).toMatchObject({ 'track:a::saw.freq.0': 'g1' });
        await s.run('g1');
        expect(Object.values(s.claimOwners())).not.toContain('g1');
    });

    it('that comments code out or in is held by whoever made it', async () => {
        const s = await start([
            'kick: $saw(1)',
            '// hat: $saw(2)',
            'bass: $saw(3)',
            '    .lpf(4)',
            'lead: $saw(5)',
            '    // .hpf(6)',
        ]);
        const at = (code: string) => s.docText().indexOf(code);
        s.editAt('g1', at('kick'), 0, '// ');
        s.editAt('g2', at('// hat'), 3, '');
        s.editAt('host', at('.lpf'), 0, '// ');
        s.editAt('g1', at('// .hpf'), 3, '');
        s.editAt('g2', at('// kick'), 0, 'snare: $saw(7)\n');
        expect(s.claimOwners()).toEqual({
            'track:bass::lpf': 'host',
            'track:hat': 'g2',
            'track:kick::delete': 'g1',
            'track:lead::hpf': 'g1',
            'track:snare': 'g2',
        });
    });
});

describe('statements of the same kind', () => {
    const [ONE, TWO, THREE, FOUR] = [1, 2, 3, 4].map(
        (n) => `$out($sine(${n}))`,
    );
    const BASS = "bass: $saw('c2')";

    /** Each outline in the text, with who holds it. */
    const outlines = (s: SessionSim) => {
        const claims = Object.fromEntries(
            Object.entries(s.claimOwners()).map(([slotId, peerId]) => [
                slotId,
                { peerId, slotId },
            ]),
        );
        return computeLiveBufferVisuals(s.docText(), {
            claims,
            playing: s.committedSource()!,
            schemas,
        }).map(({ facetId, ownerPeerId }) => [facetId, ownerPeerId]);
    };

    it('are held by whoever deleted, added or edited them', async () => {
        const s = await start(['type N = number', ONE, TWO, BASS, THREE]);
        edit('g1', `${ONE}\n`, '');
        expect(outlines(s)).toEqual([['call:$out::delete', 'g1']]);
        edit('g2', BASS, `${FOUR}\n${BASS}`);
        edit('host', '$sine(3)', '$sine(5)');
        expect(outlines(s)).toEqual([
            ['call:$out#1', 'g2'],
            ['call:$out#2::out.0/sine.freq', 'host'],
            ['call:$out::delete', 'g1'],
        ]);
    });

    it('are held by whoever edited them while others do not parse', async () => {
        const s = await start([ONE, TWO]);
        edit('g1', ONE, `${THREE}\n${ONE}`);
        edit('g2', '$sine(2)', '$sine(5)');
        edit('g2', '$sine(5))', '$sine(5)');
        expect(s.claimOwners()).toMatchObject({
            'call:$out': 'g1',
            'call:$out#2': 'g2',
        });
    });

    it('play with the update of whoever added them, and no other', async () => {
        const s = await start([ONE, TWO, BASS, THREE]);
        const five = '$out($sine(5))';
        edit('g2', BASS, `${FOUR}\n${BASS}`);
        edit('g1', BASS, `${five}\n${BASS}`);
        expect((await s.run('g1')).source).toBe(
            [ONE, TWO, five, BASS, THREE].join('\n'),
        );
        expect((await s.run('g2')).source).toBe(s.docText());
    });

    it('play with the update of whoever edits them before they play', async () => {
        const s = await start([ONE, TWO]);
        edit('g1', ONE, `${FOUR}\n${ONE}`);
        edit('g2', '4', '6');
        expect(s.claimOwners()).toEqual({ 'call:$out': 'g2' });
        expect((await s.run('g1')).source).toBe([ONE, TWO].join('\n'));
        expect((await s.run('g2')).source).toBe(s.docText());
    });

    it('keep what a control writes in them before they play', async () => {
        const s = await start([ONE, '', TWO]);
        const at = ONE.length + 1;
        s.editAt('g1', at, 0, FOUR);
        s.hostControlEdit('g2', at + FOUR.length, at + FOUR.length, '.amp(2)');
        expect((await s.run('g2')).source).toBe([ONE, '', TWO].join('\n'));
        expect((await s.run('g1')).source).toBe(s.docText());
    });
});
