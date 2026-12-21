import type { ModuleSchema } from '@modular/core';
import { afterEach, expect, it, vi } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { HostPlaybackController } from '../hostPlayback';
import { createSessionSim } from './sessionSim';

const start = async (initialSource: string) => {
    const sim = createSessionSim({
        guestPeerIds: ['g1'],
        hostPeerId: 'host',
        initialSource,
        schemas: schemasJson as unknown as ModuleSchema[],
    });
    await sim.run('host');
    return sim;
};

afterEach(() => {
    vi.restoreAllMocks();
});

it.each(["type X = typeof import('y')", 'abstract interface I {}'])(
    "leaves another performer's type with an error out of a run: %s",
    async (type) => {
        const sim = await start("lead: $sine('e4')");
        sim.editAt('g1', 0, 0, `${type}\n`);
        sim.editReplace('host', "'e4'", "'g4'");
        const { source } = await sim.run('host');
        expect(source).toBe("lead: $sine('g4')");
        sim.dispose();
    },
);

it('names lines of the live buffer in the errors of a run made without broken text', async () => {
    const sim = await start("bass: $saw('c2')\nlead: $sine('e4')");
    sim.editReplace('g1', "'c2')", '\n\n\n(');
    const validate = vi.spyOn(
        HostPlaybackController.prototype,
        'validatePrepared',
    );
    await sim.run('host');
    const [, prepared, editorSource] = validate.mock.calls[0];
    expect(prepared.runSource).toBe("bass: $saw('c2')\nlead: $sine('e4')");
    expect(editorSource).toBe(sim.docText());
    sim.dispose();
});
