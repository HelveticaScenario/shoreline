import { describe, expect, it } from 'vitest';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import type { DSLExecuteResult } from '../../shared/ipcTypes';
import { sliderText } from './playedRunsFixture';
import { slotRunsHarness } from './slotRunsHarness';

const SONG = '/ws/song.sl';

const saw = (cut: number) => [sliderText('cut', cut), 'bass: $saw(cut)'];
const sine = (cut: number) => [sliderText('cut', cut), 'bass: $sine(cut)'];

/** `saw(1)` plays, run from buffer `sourceId`. */
async function playing(sourceId = SONG) {
    const harness = slotRunsHarness();
    const { engine, run, runs } = harness;
    await run(saw(1), undefined, { sourceId });
    return {
        ...harness,
        /** Runs `lines` from `SONG`, which commits the staged patch. */
        runStaged: async (lines: string[]) => {
            const { staged } = engine;
            const result = await run(lines, undefined, { sourceId: SONG });
            expect(engine.committed.at(-1)).toBe(staged);
            return result;
        },
        stage: (lines: string[]) =>
            runs.prepareSessionPatch(
                'song.sl',
                lines.join('\n'),
                [],
                new AbortController().signal,
            ),
    };
}

/** The strips `result` gives the mixers, each with its mute and solo. */
const strips = (result: DSLExecuteResult) =>
    [
        ...((result.appliedPatch?.vuMeters ?? []) as VuMeterDef[]),
        ...(result.videoStrips ?? []),
    ].map(({ key, mute, solo }) => ({ key, mute, solo }));

describe('a run whose patch a session staged ahead of it', () => {
    it('plays a control moved since, and says so', async () => {
        const { moveCut, played, runStaged, stage } = await playing();
        await stage(sine(1));
        moveCut(SONG, 3);

        const result = await runStaged(sine(1));

        expect(played()).toBe(sine(3).join('\n'));
        expect(result.source).toBe(sine(3).join('\n'));
    });

    it('takes the staged patch when its text has the move too', async () => {
        const { moveCut, played, runStaged, stage } = await playing();
        await stage(sine(1));
        moveCut(SONG, 3);

        await runStaged(sine(3));

        expect(played()).toBe(sine(3).join('\n'));
    });

    it('plays a control moved while the patch compiled', async () => {
        const { moveCut, played, runStaged, stage } = await playing();
        const staging = stage(sine(1));
        moveCut(SONG, 3);
        await staging;

        await runStaged(sine(1));

        expect(played()).toBe(sine(3).join('\n'));
    });

    it('shows the mutes and solos clicked since, of sounds and pictures', async () => {
        const { engine, runStaged, stage } = await playing();
        const patch = ['bass: $sine(1)', 'back: $v.osc(9)', 'top: $v.osc(5)'];
        await stage(patch);
        const { staged } = engine;
        const picture = {
            blend: 'normal',
            isGroup: false,
            levels: {},
            picture: 0,
        } as const;
        const gates = { back: false, bass: false, top: true };
        engine.mixerGates = (updateId) => (updateId === staged ? gates : null);
        engine.mixerSpec = (updateId) =>
            updateId === staged
                ? {
                      strips: [
                          {
                              key: 'bass',
                              kind: 'track',
                              mute: true,
                              muteModuleId: '__vuMute_bass',
                              solo: false,
                          },
                      ],
                      video: {
                          strips: [
                              {
                                  ...picture,
                                  key: 'back',
                                  mute: true,
                                  solo: false,
                              },
                              {
                                  ...picture,
                                  key: 'top',
                                  mute: false,
                                  solo: true,
                              },
                          ],
                      },
                  }
                : null;

        const result = await runStaged(patch);

        expect(strips(result).filter(({ key }) => key in gates)).toEqual([
            { key: 'bass', mute: true, solo: false },
            { key: 'back', mute: true, solo: false },
            { key: 'top', mute: false, solo: true },
        ]);
        expect(result.mixerGates).toEqual(gates);
    });

    it('leaves out a move made before that settles after', async () => {
        const { moveCut, played, runStaged, stage } = await playing();
        const before = Date.now() - 100;
        await stage(sine(1));
        moveCut(SONG, 3, before);
        expect(played()).toBe(saw(3).join('\n'));

        const result = await runStaged(sine(1));

        expect(played()).toBe(sine(1).join('\n'));
        expect(result.source).toBe(sine(1).join('\n'));
    });

    it('plays as it was sent when it switches buffers', async () => {
        const { moveCut, played, runStaged, stage } = await playing('/ws/b.sl');
        await stage(sine(1));
        moveCut('/ws/b.sl', 3);
        expect(played()).toBe(saw(3).join('\n'));

        const result = await runStaged(sine(1));

        expect(played()).toBe(sine(1).join('\n'));
        expect(result.source).toBe(sine(1).join('\n'));
    });
});
