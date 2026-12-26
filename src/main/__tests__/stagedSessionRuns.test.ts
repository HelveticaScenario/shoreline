import { describe, expect, it } from 'vitest';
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
