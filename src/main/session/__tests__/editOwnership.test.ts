import type { ModuleSchema } from '@modular/core';
import { afterEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const schemas = schemasJson as unknown as ModuleSchema[];
const BASS = "bass: $saw('c2')";
const LEAD = "lead: $sine('e4')";
const PAD = "pad: $tri('g3')";
let sim: SessionSim;
/** An edit made while the next run is checked. */
let duringRun: (() => void) | null = null;

async function start(...lines: string[]): Promise<SessionSim> {
    sim = createSessionSim({
        guestPeerIds: ['g1', 'g2'],
        hostPeerId: 'host',
        initialSource: lines.join('\n'),
        schemas,
        whileValidating: () => {
            const typed = duringRun;
            duringRun = null;
            typed?.();
        },
    });
    await sim.run('host');
    return sim;
}

function edit(peer: string, search: string, replacement: string): void {
    const at = sim.docText().indexOf(search);
    expect(at, `"${search}" in ${sim.docText()}`).toBeGreaterThanOrEqual(0);
    sim.editAt(peer, at, search.length, replacement);
}

/** Presses Backspace after `text` until it is gone. */
function backspace(peer: string, text: string): void {
    let end = sim.docText().indexOf(text) + text.length;
    for (let i = 0; i < text.length; i++) {
        sim.editAt(peer, --end, 1, '');
    }
}

/** The statements a run plays. */
async function plays(peer: string): Promise<string[]> {
    const { source } = await sim.run(peer);
    return source.split('\n').filter((line) => /^\w/.test(line));
}

afterEach(() => {
    sim.dispose();
});

describe('who owns an edit', () => {
    it.each([LEAD, `${LEAD}\n`, PAD, `\n${PAD}`])(
        'drops a track its performer backspaces away: %j',
        async (text) => {
            await start(BASS, LEAD, PAD);
            backspace('g1', text);
            const gone = text.trim();
            expect(await plays('host')).toContain(gone);
            expect(await plays('g1')).toEqual(
                [BASS, LEAD, PAD].filter((line) => line !== gone),
            );
        },
    );

    it('leaves a value typed during a run with its performer', async () => {
        await start(BASS, LEAD);
        edit('g1', "'c2'", "'d2'");
        duringRun = () => edit('g1', "'d2'", "'f2'");
        expect(await plays('g1')).toEqual(["bass: $saw('d2')", LEAD]);
        expect(await plays('host')).toEqual(["bass: $saw('d2')", LEAD]);
        expect(await plays('g1')).toEqual(["bass: $saw('f2')", LEAD]);
    });

    it('gives a track deleted beside a broken one to whoever deleted it', async () => {
        await start(BASS, LEAD, PAD);
        edit('g1', BASS, 'bass: $saw(');
        edit('g2', `${LEAD}\n`, '');
        expect(await plays('host')).toEqual([BASS, LEAD, PAD]);
        edit('g1', 'bass: $saw(', BASS);
        expect(await plays('g1')).toEqual([BASS, LEAD, PAD]);
        edit('g2', "'g3'", "'a3'");
        expect(await plays('g2')).toEqual([BASS, "pad: $tri('a3')"]);
    });

    it('gives both halves of a rename beside a broken track to its performer', async () => {
        await start(BASS, LEAD);
        edit('g1', BASS, 'bass: $saw(');
        edit('g2', 'lead', 'tune');
        expect(await plays('host')).toEqual([BASS, LEAD]);
        expect(await plays('g2')).toEqual([BASS, "tune: $sine('e4')"]);
    });

    it('gives a commented-out track to whoever commented it out once the one beside it parses', async () => {
        await start(BASS, LEAD);
        edit('g1', BASS, 'bass: $saw(');
        edit('g2', LEAD, `// ${LEAD}`);
        expect(await plays('host')).toEqual([BASS, LEAD]);
        edit('g1', 'bass: $saw(', BASS);
        expect(await plays('host')).toEqual([BASS, LEAD]);
        expect(await plays('g2')).toEqual([BASS]);
    });

    it('gives a pending edit back when its track is deleted and restored', async () => {
        await start(BASS, LEAD);
        edit('g1', "'e4'", "'g4'");
        edit('host', "\nlead: $sine('g4')", '');
        expect(sim.claimOwners()).toEqual({ 'track:lead::delete': 'host' });
        sim.peer('host').undoStep();
        expect(sim.docText()).toContain("'g4'");
        expect(await plays('host')).toEqual([BASS, LEAD]);
        expect(await plays('g1')).toEqual([BASS, "lead: $sine('g4')"]);
    });

    it('gives a track that never played back when its deletion is undone', async () => {
        await start(BASS, LEAD);
        edit('g1', LEAD, `${LEAD}\n${PAD}`);
        backspace('host', `\n${PAD}`);
        expect(sim.claimOwners()).toEqual({});
        for (let i = 0; i <= PAD.length; i++) {
            sim.peer('host').undoStep();
        }
        expect(sim.claimOwners()).toEqual({ 'track:pad': 'g1' });
        expect(await plays('host')).toEqual([BASS, LEAD]);
        expect(await plays('g1')).toEqual([BASS, LEAD, PAD]);
    });

    it.each([
        ['before', 'amp(1).reverb(1)'],
        ['after', 'reverb(1).amp(1)'],
    ])(
        'gives a new module back when code beside it, %s it, has played since',
        async (_, modules) => {
            await start("a: $saw('c2').lpf(800)");
            for (const each of modules.split('.').toReversed()) {
                edit('host', "'c2')", `'c2').${each}`);
            }
            edit('g1', 'reverb(1)', 'reverb(2)');
            await sim.run('host');
            expect(sim.claimOwners()).toEqual({ 'track:a::reverb': 'g1' });
            sim.peer('g1').undoStep();
            expect(sim.claimOwners()).toEqual({ 'track:a::reverb': 'host' });
        },
    );

    it("gives another performer's value back when typing over it is undone", async () => {
        await start(BASS, LEAD);
        edit('g1', "'e4'", "'g4'");
        edit('g2', "'g4'", "'a4'");
        const holder = (peer: string) => ({ 'track:lead::sine.freq': peer });
        expect(sim.claimOwners()).toEqual(holder('g2'));
        // An update of someone else's in between changes nothing.
        edit('host', "'c2'", "'d2'");
        await plays('host');
        sim.peer('g2').undoStep();
        expect(sim.claimOwners()).toEqual(holder('g1'));
        sim.peer('g2').undo.redo();
        expect(sim.claimOwners()).toEqual(holder('g2'));
    });

    it('leaves a value with whoever wrote it once someone deletes it and types it again', async () => {
        await start(BASS, LEAD);
        edit('g1', "'e4'", "'g4'");
        edit('g2', "'g4'", '');
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'g2' });
        edit('g2', '$sine()', "$sine('g4')");
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'g1' });
        edit('g2', "'g4'", "'a4'");
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'g2' });
        sim.peer('g2').undoStep();
        expect(sim.claimOwners()).toEqual({ 'track:lead::sine.freq': 'g1' });
    });

    it('gives a new module back to whoever wrote it once what was typed in it is deleted', async () => {
        await start(LEAD);
        edit('g1', LEAD, `${LEAD}.hpf(200)`);
        edit('g2', '200', '200 +');
        expect(sim.claimOwners()).toEqual({
            'track:lead': 'g2',
            'track:lead::hpf': 'g2',
        });
        backspace('host', ' +');
        expect(sim.claimOwners()).toEqual({ 'track:lead::hpf': 'g1' });
    });

    it('leaves a new module with whoever deletes what finished it', async () => {
        await start(BASS, LEAD);
        edit('g1', LEAD, `${LEAD}.hpf(`);
        edit('g2', '.hpf(', '.hpf(200)');
        backspace('host', '200)');
        await expect(sim.run('host')).rejects.toThrow(/not finished/);
        edit('g1', "'c2'", "'d2'");
        expect(await plays('g1')).toEqual(["bass: $saw('d2')", LEAD]);
    });

    it('leaves what a performer deletes and puts back with them, whoever typed the like elsewhere', async () => {
        await start("a: $saw('c2')", "b: $saw('c2')");
        edit('g1', "a: $saw('c2')", "a: $saw('d2')");
        edit('host', "b: $saw('c2')", "b: $saw('d2')");
        edit('g1', "b: $saw('d2')", "b: $saw('c2')");
        edit('g1', "a: $saw('d2')", '');
        sim.peer('g1').undoStep();
        expect(sim.claimOwners()).toEqual({ 'track:a::saw.freq': 'g1' });
    });

    it('gives a new track back once its deletion is undone, also after an update', async () => {
        await start(BASS);
        edit('host', BASS, `${BASS}\n${LEAD}`);
        edit('g1', "'e4'", "'g4'");
        edit('host', LEAD.replace("'e4'", "'g4'"), '');
        await sim.run('host');
        sim.peer('host').undoStep();
        expect(sim.claimOwners()).toEqual({ 'track:lead': 'g1' });
    });

    it('puts back what one performer deleted beside what another did', async () => {
        await start(BASS, LEAD, PAD);
        edit('g1', `\n${PAD}`, '');
        edit('g2', `\n${LEAD}`, '');
        sim.peer('g1').undoStep();
        expect(sim.docText()).toBe(`${BASS}\n${PAD}`);
        expect(sim.claimOwners()).toEqual({ 'track:lead::delete': 'g2' });
        expect(await plays('g1')).toEqual([BASS, LEAD, PAD]);
        expect(await plays('g2')).toEqual([BASS, PAD]);
    });

    it("plays the sender's edits in a track another performer left broken", async () => {
        await start("bass: $saw('c2').lpf(800)", LEAD);
        edit('g1', '(800)', '(800 +)');
        edit('host', "'c2'", "'d2'");
        edit('host', "'e4'", "'g4'");
        expect(await plays('host')).toEqual([
            "bass: $saw('d2').lpf(800)",
            "lead: $sine('g4')",
        ]);
    });
});

describe("one performer's edits beside another's", () => {
    it('keeps every other element when one is removed and another added', async () => {
        await start("x: $mix([$saw('a'), $sine('b'), $tri('c')])");
        edit('host', "$saw('a'), ", '');
        edit('g1', "$tri('c')", "$tri('c'), $pulse('d')");
        expect(await plays('host')).toEqual([
            "x: $mix([$sine('b'), $tri('c')])",
        ]);
        expect(await plays('g1')).toEqual([
            "x: $mix([$sine('b'), $tri('c'), $pulse('d')])",
        ]);
    });

    it('plays one performer removing and adding elements as written', async () => {
        await start("x: $mix([$saw('a'), $sine('b'), $tri('c')])");
        edit('host', "$saw('a'), ", '');
        edit('host', "$tri('c')", "$tri('c'), $pulse('d')");
        expect(await plays('host')).toEqual([
            "x: $mix([$sine('b'), $tri('c'), $pulse('d')])",
        ]);
    });

    it('divides a chain on a parenthesized sum by module', async () => {
        await start("x: ($saw('a') + $sine('b')).lpf(800).track({ gain: 4 })");
        edit('host', '800', '900');
        edit('g1', 'gain: 4', 'gain: 3');
        edit('g2', "'b'", "'d'");
        expect(await plays('g1')).toEqual([
            "x: ($saw('a') + $sine('b')).lpf(800).track({ gain: 3 })",
        ]);
        expect(await plays('host')).toEqual([
            "x: ($saw('a') + $sine('b')).lpf(900).track({ gain: 3 })",
        ]);
        expect(await plays('g2')).toEqual([
            "x: ($saw('a') + $sine('d')).lpf(900).track({ gain: 3 })",
        ]);
    });

    it('keeps each statement once when one is inserted among its like', async () => {
        const cfg = 'const cfg = { a: 1, b: 2, c: 0 }';
        const lines = [cfg, 'cfg.a = 3', 'cfg.b = 4', 'x: $saw(cfg.a)'];
        const inserted = lines.toSpliced(2, 0, 'cfg.c = 9');
        await start(...lines);
        sim.editAt('host', sim.docText().indexOf('cfg.b'), 0, 'cfg.c = 9\n');
        edit('g1', '$saw(cfg.a)', '$sine(cfg.a)');
        expect(await plays('g1')).toEqual(lines.with(3, 'x: $sine(cfg.a)'));
        expect(await plays('host')).toEqual(
            inserted.with(4, 'x: $sine(cfg.a)'),
        );
    });
});
