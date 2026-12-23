import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { cut, MOVES, pasteAfter, typeAfter } from './editorGestures';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
let sim: SessionSim | null = null;

const NOTE = "bass: $saw('c2')\n";
const LPF = '    .lpf(800)\n';
const REVERB = '    .reverb(2)\n';
const AMP = '    .amp(3)\n';

async function start(...lines: string[]): Promise<SessionSim> {
    sim = createSessionSim({
        guestPeerIds: ['ana', 'ben'],
        hostPeerId: 'host',
        initialSource: lines.join(''),
        schemas,
    });
    await sim.run('host');
    return sim;
}

/** What an update from `peerId` plays, less the line break that ends it. */
const plays = async (s: SessionSim, peerId: string) =>
    `${(await s.run(peerId)).source.trimEnd()}\n`;

afterEach(() => {
    sim?.dispose();
    sim = null;
});

describe.each(Object.entries(MOVES))('moving a module by %s', (_, move) => {
    it("leaves the move out of another performer's update", async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        move(s, 'ben', LPF, REVERB);
        s.editReplace('ana', 'c2', 'd2');
        const note = NOTE.replace('c2', 'd2');
        expect(await plays(s, 'ana')).toBe(note + LPF + REVERB + AMP);
        expect(await plays(s, 'ben')).toBe(note + REVERB + LPF + AMP);
    });

    it('leaves a value changed in the module before the move with its owner', async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        s.editReplace('ana', '800', '400');
        const lpf = LPF.replace('800', '400');
        move(s, 'ben', lpf, REVERB);
        expect(s.claimOwners()).toEqual({
            'track:bass::lpf.cutoff': 'ana',
            'track:bass::order': 'ben',
        });
        expect(await plays(s, 'ben')).toBe(NOTE + REVERB + LPF + AMP);
        expect(await plays(s, 'ana')).toBe(NOTE + REVERB + lpf + AMP);
    });

    it('leaves a value changed in the module it passes with its owner', async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        s.editReplace('ana', '(2)', '(4)');
        const reverb = REVERB.replace('2', '4');
        move(s, 'ben', LPF, reverb);
        expect(await plays(s, 'ana')).toBe(NOTE + LPF + reverb + AMP);
        expect(await plays(s, 'ben')).toBe(NOTE + reverb + LPF + AMP);
    });

    it('leaves a module added before the move with its owner', async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        const hpf = '    .hpf(300)\n';
        pasteAfter(s, 'ana', hpf, LPF);
        move(s, 'ben', hpf, REVERB);
        expect(Object.values(s.claimOwners())).toEqual(['ana']);
        expect(await plays(s, 'ana')).toBe(NOTE + LPF + REVERB + hpf + AMP);
    });

    it('leaves a module replaced before the move with its owner', async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        s.editReplace('ana', '.lpf(800)', '.hpf(300)');
        const hpf = LPF.replace('.lpf(800)', '.hpf(300)');
        move(s, 'ben', hpf, REVERB);
        expect(new Set(Object.values(s.claimOwners()))).toEqual(
            new Set(['ana']),
        );
        expect(await plays(s, 'ana')).toBe(s.docText());
    });

    it('leaves the module with its owner while others keep editing', async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        s.editReplace('ana', '800', '400');
        s.editReplace('host', '(3)', '(4)');
        const lpf = LPF.replace('800', '400');
        move(s, 'ben', lpf, REVERB);
        s.editReplace('host', "'c2'", "'e2'");
        expect(s.claimOwners()).toEqual({
            'track:bass::amp.factor': 'host',
            'track:bass::lpf.cutoff': 'ana',
            'track:bass::order': 'ben',
            'track:bass::saw.freq': 'host',
        });
    });
});

describe('a module that was cut', () => {
    const lpf = LPF.replace('800', '400');

    async function startCut(): Promise<SessionSim> {
        const s = await start(NOTE, LPF, REVERB, AMP);
        s.editReplace('ana', '800', '400');
        cut(s, 'ben', lpf);
        return s;
    }

    it("goes back to its owner when another performer's edit and update land before the paste", async () => {
        const s = await startCut();
        s.editReplace('host', "'c2'", "'e2'");
        await s.run('host');
        pasteAfter(s, 'ben', lpf, REVERB);
        expect(s.claimOwners()).toEqual({
            'track:bass::lpf.cutoff': 'ana',
            'track:bass::order': 'ben',
        });
    });

    it('goes back to its owner when the cut is undone', async () => {
        const s = await startCut();
        s.peer('ben').undo.undo();
        expect(s.claimOwners()).toEqual({ 'track:bass::lpf.cutoff': 'ana' });
    });

    it('goes back to its owner when another module was cut before it', async () => {
        const s = await start(NOTE, LPF, REVERB, AMP);
        s.editReplace('host', '(3)', '(4)');
        cut(s, 'ben', REVERB);
        s.editReplace('ana', '800', '400');
        cut(s, 'ben', lpf);
        pasteAfter(s, 'ben', lpf, AMP.replace('3', '4'));
        expect(s.claimOwners()).toMatchObject({
            'track:bass::amp.factor': 'host',
            'track:bass::lpf.cutoff': 'ana',
        });
    });

    it('belongs to whoever pastes it with another value', async () => {
        const s = await startCut();
        pasteAfter(s, 'ben', LPF.replace('800', '500'), REVERB);
        expect(s.claimOwners()).toEqual({
            'track:bass::lpf.cutoff': 'ben',
            'track:bass::order': 'ben',
        });
    });

    it('belongs to another performer who types the same one', async () => {
        const s = await startCut();
        typeAfter(s, 'host', lpf, REVERB);
        expect(s.claimOwners()['track:bass::lpf.cutoff']).toBe('host');
    });
});

it('leaves a value typed over and back with the last to type it', async () => {
    const s = await start(NOTE, LPF, REVERB, AMP);
    s.editReplace('ana', '800', '400');
    s.editReplace('ben', '400', '500');
    s.editReplace('ben', '500', '400');
    expect(s.claimOwners()).toEqual({ 'track:bass::lpf.cutoff': 'ben' });
});
