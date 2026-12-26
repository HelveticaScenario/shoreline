import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createHostSim, type HostSim } from './hostSim';

const KICK = "kick: $sine('c1')";
const BASS = "bass: $saw('c2')";

let workspace: string;
let sim: HostSim;
let untitled: string;

beforeEach(async () => {
    workspace = await fsp.mkdtemp(path.join(os.tmpdir(), 'sl-saved-over-'));
    sim = await createHostSim({ 'song.sl': KICK }, workspace);
    await sim.run('ana', 'song.sl');
    untitled = sim.host.createUntitledBuffer('').path;
    sim.edit('ben', untitled, (text) => text.insert(0, BASS));
});
afterEach(async () => {
    await sim.host.dispose();
    await fsp.rm(workspace, { force: true, recursive: true });
});

it('a buffer saved over the file that plays is an edit of whoever saved it', async () => {
    await sim.host.promoteUntitled(untitled, 'song.sl', '', 'ben');
    expect(sim.text('song.sl')).toBe(BASS);
    expect(new Set(sim.owners('song.sl'))).toEqual(new Set(['ben']));
    expect(await sim.run('ana', 'song.sl')).toBe(KICK);
    expect(await sim.run('ben', 'song.sl')).toBe(BASS);
    expect(sim.owners('song.sl')).toEqual([]);
});

it('a buffer saved as a file of its own is no one’s edit', async () => {
    await sim.host.promoteUntitled(untitled, 'new.sl', '', 'ben');
    expect(sim.owners('new.sl')).toEqual([]);
    expect(await sim.run('ana', 'new.sl')).toBe(BASS);
});
