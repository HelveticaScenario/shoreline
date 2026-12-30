import { pathToFileURL } from 'node:url';
import type { PatchGraph, PatchMixerSpec, VideoMixState } from '@modular/core';
import { describe, expect, it, vi } from 'vitest';
import { sliderText } from './playedRunsFixture';
import { slotRunsHarness } from './slotRunsHarness';
import { getVideoShader } from '../videoBridge';
import { stripState } from '../../shared/video/__tests__/stripState';

describe('slot runs against the engine', () => {
    it('refuses a run with a broken slot, leaving what plays', async () => {
        const { engine, run } = slotRunsHarness();
        await run(['bass: $saw("c2")', 'lead: $sine("e4")']);
        const applied = engine.applied;

        await expect(run(['bass: $saw(', 'lead: $sine("g4")'])).rejects.toThrow(
            /unfinished/,
        );
        expect(engine.applied).toBe(applied);
    });

    it.each(['prepared off the main thread', 'submitted on it', 'staged'])(
        'tells of a run that landed just before the next one, %s, plays',
        async (route) => {
            const { engine, heard, run, runs } = slotRunsHarness();
            engine.supersedePrepares = route === 'submitted on it';
            const first = ['bass: $saw("c2")'];
            const second = ['bass: $saw("c3")'];
            await run(['bass: $saw("c1")']);
            await run(first, 'NextBar');
            engine.landQueued();
            if (route === 'staged') {
                await runs.prepareSessionPatch(
                    'song.sl',
                    second.join('\n'),
                    [],
                    new AbortController().signal,
                );
            }

            await run(second, undefined, {
                sourceId: route === 'staged' ? '/ws/song.sl' : 'song',
            });

            expect(heard).toEqual(['bass: $saw("c1")', ...first, ...second]);
        },
    );

    it('answers a patch the engine graph check refuses with its errors and source lines', async () => {
        const { engine, run } = slotRunsHarness();

        const result = await run([
            'a: $sine("c4")',
            'b: $sine({ type: "cable", module: "ghost", port: "output" })',
        ]);

        expect(result.success).toBe(false);
        const [error] = result.errors![0].errors!;
        expect(error.message).toContain("Module 'ghost' not found");
        expect(result.sourceLocationMap![error.moduleId!].line).toBe(2);
        expect(engine.sent).toEqual([]);
        expect(engine.committed).toEqual([]);
    });

    it('submits on the main thread when another prepare took the staged patch', async () => {
        const { engine, run } = slotRunsHarness();
        engine.supersedePrepares = true;

        const result = await run(['bass: $saw("c2")']);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([]);
        expect(engine.sent).toEqual([result.updateId]);
    });

    it.each([
        ['prepared off the main thread', false],
        ['submitted on it', true],
    ])(
        'plays a control moved while the patch compiled, %s',
        async (_case, supersedePrepares) => {
            const { engine, moveCut, played, run } = slotRunsHarness();
            engine.supersedePrepares = supersedePrepares;
            await run([sliderText('cut', 1), 'bass: $saw(cut)']);

            const next = [sliderText('cut', 1), 'bass: $sine(cut)'];
            await run(next, undefined, {}, () => moveCut('song', 3));

            expect(played()).toBe(
                [sliderText('cut', 3), 'bass: $sine(cut)'].join('\n'),
            );
        },
    );

    it('keeps a mute the engine made in an update it sends again', async () => {
        const { engine, run } = slotRunsHarness();
        await run(['bass: $saw("c2")'], 'NextBar');
        engine.supersedePrepares = true;
        const send = engine.updatePatch.bind(engine);
        const mixers: (PatchMixerSpec | undefined)[] = [];
        engine.updatePatch = (patch, trigger) => {
            mixers.push(structuredClone(patch.mixer));
            const waiting = engine.queued;
            const sent = send(patch, trigger);
            // The update held for its bar lands while the first one is sent.
            if (waiting !== null) {
                engine.landQueued();
            }
            return sent;
        };
        const mutedSpec = (): PatchMixerSpec => ({
            strips: mixers[0]!.strips.map((strip) => ({
                ...strip,
                mute: true,
            })),
        });
        engine.mixerSpec = vi.fn(mutedSpec);

        await run(['bass: $saw("c3")']);

        expect(engine.sent).toHaveLength(2);
        expect(engine.mixerSpec).toHaveBeenCalledWith(engine.sent[0]);
        expect(mixers[0]!.strips[0].mute).toBe(false);
        expect(mixers[1]).toEqual(mutedSpec());
    });

    it('sends a switch held for its session bar again as it was sent', async () => {
        const { engine, run } = slotRunsHarness();
        await run(['bass: $saw("c2")'], 'NextBar');
        engine.supersedePrepares = true;
        const send = engine.updatePatch.bind(engine);
        const patches: PatchGraph[] = [];
        engine.updatePatch = (patch, trigger) => {
            patches.push(structuredClone(patch));
            const waiting = engine.queued;
            const sent = send(patch, trigger);
            if (waiting !== null) {
                engine.landQueued();
            }
            return sent;
        };
        // What the playing song has under the ids both songs share.
        engine.getModuleParams = vi.fn((ids: string[]) =>
            Object.fromEntries(ids.map((id) => [id, { freq: 'other song' }])),
        );

        await run(['bass: $saw("c3")'], 'Immediate', {
            atBar: 0,
            sourceId: 'other',
        });

        expect(patches).toHaveLength(2);
        expect(patches[1]).toEqual(patches[0]);
        expect(engine.getModuleParams).not.toHaveBeenCalled();
    });

    /** Update `updateId`'s mix, whose track `back` is muted. */
    const mutedMix = (updateId: number): VideoMixState => ({
        strips: [stripState('back', { readable: false, shown: false })],
        updateId,
    });

    it.each(['prepared off the main thread', 'submitted on it', 'staged'])(
        'sends a shader with the video mix the engine has for its update, %s',
        async (route) => {
            const { engine, run, runs } = slotRunsHarness();
            engine.videoMix = mutedMix;
            engine.supersedePrepares = route === 'submitted on it';
            const lines = ['back: $v.osc(10)'];
            if (route === 'staged') {
                await runs.prepareSessionPatch(
                    'song.sl',
                    lines.join('\n'),
                    [],
                    new AbortController().signal,
                );
            }

            const { updateId } = await run(lines);

            const sent = getVideoShader();
            expect(sent.updateId).toBe(updateId);
            expect(sent.shader!.tracks.map(({ key }) => key)).toEqual(['back']);
            expect(sent.mix).toEqual(mutedMix(updateId!));
        },
    );

    it('sends the video mix of a first patch that waits for its bar', async () => {
        const { engine, run } = slotRunsHarness();
        engine.videoMix = mutedMix;
        const { updateId } = await run(['_back: $v.osc(10)'], 'NextBar');
        expect(engine.queued).toBe(updateId);
        expect(getVideoShader().mix).toEqual(mutedMix(updateId!));
    });

    it('plays a run that switches buffers as it was sent', async () => {
        const { engine, moveCut, played, run } = slotRunsHarness();
        const lines = [sliderText('cut', 1), 'bass: $saw(cut)'];
        await run(lines);
        await run(lines, 'NextBar', { sourceId: 'other' });

        await run(lines, undefined, {}, () => {
            moveCut('song', 3);
            engine.landQueued();
        });

        expect(played()).toBe(lines.join('\n'));
    });

    it('leaves out a control moved in a patch that no longer plays', async () => {
        const { engine, moveCut, played, run } = slotRunsHarness();
        const lines = [sliderText('cut', 1), 'bass: $saw(cut)'];
        await run(lines);
        await run(lines, undefined, { sourceId: 'other' });
        await run(lines, 'NextBar');

        moveCut('song', 3);

        expect(played()).toBe(lines.join('\n'));
        engine.landQueued();
        expect(played()).toBe(lines.join('\n'));
    });

    it('commits a staged session patch when the run of its source arrives', async () => {
        const { engine, run, runs } = slotRunsHarness();
        const source = ['bass: $saw("c2")'];
        await runs.prepareSessionPatch(
            'song.sl',
            source.join('\n'),
            [],
            new AbortController().signal,
        );
        const staged = engine.staged;

        const result = await run(source);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([staged]);
    });

    it('waits for the load of a sample that a run it replaces is still loading', async () => {
        const { engine, runs } = slotRunsHarness();
        const update = (signal: AbortSignal) => {
            const started = runs.startSlotRun({
                source: "kick: $sampler('/wavs/kick.wav', $clock.beat)",
                sourceId: 'song',
            });
            return Promise.resolve(runs.prepareSlotRun(started, signal));
        };
        const replaced = new AbortController();
        const first = update(replaced.signal);
        await vi.waitFor(() => expect(engine.preloads).toHaveLength(1));
        replaced.abort();
        const second = update(new AbortController().signal);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(engine.preloads).toEqual(['/wavs/kick.wav']);
        const settled = Promise.allSettled([first, second]);
        engine.loadSamples();
        // The file may have changed since, so it is asked for once more.
        await vi.waitFor(() => expect(engine.preloads).toHaveLength(2));
        await settled;
    });

    it('notes for the history the file of each run', async () => {
        const { history, run } = slotRunsHarness();
        const sent = await run(['bass: $saw("c2")'], undefined, {
            filePath: '/ws/song.sl',
        });
        await run(['bass: $saw("c3")']);

        expect(history.noteSubmitted.mock.calls).toEqual([
            [
                sent.updateId,
                {
                    filePath: '/ws/song.sl',
                    sourceId: 'song',
                },
            ],
            [
                expect.any(Number),
                {
                    filePath: undefined,
                    sourceId: 'song',
                },
            ],
        ]);
    });

    it('leaves a staged session patch of other text and runs the slow way', async () => {
        const { engine, run, runs } = slotRunsHarness();
        await runs.prepareSessionPatch(
            'song.sl',
            'bass: $saw("c2")',
            [],
            new AbortController().signal,
        );

        const result = await run(['bass: $saw("c3")']);

        expect(result.success).toBe(true);
        expect(engine.committed).toEqual([result.updateId]);
        expect(engine.staged).toBeNull();
    });

    it('drops a staged session patch once another update applies', async () => {
        const { engine, run, runs } = slotRunsHarness();
        const source = ['bass: $saw("c2")'];
        await runs.prepareSessionPatch(
            'song.sl',
            source.join('\n'),
            [],
            new AbortController().signal,
        );
        const staged = engine.staged;
        engine.applied = 99;

        const result = await run(source);

        expect(result.success).toBe(true);
        expect(engine.committed).not.toContain(staged);
    });

    it('discarding the session staging leaves a local prepared patch staged', () => {
        const { engine, runs } = slotRunsHarness();
        engine.staged = 42;

        runs.discardPreparedSessionPatch();

        expect(engine.staged).toBe(42);
    });

    it('compiles a shared untitled buffer with no file URI, staged or validated', async () => {
        const { compiledUris, runs } = slotRunsHarness();
        const source = 'bass: $saw("c2")';

        await runs.prepareSessionPatch(
            'untitled:1',
            source,
            [],
            new AbortController().signal,
        );
        await runs.validatePlaybackCandidate('untitled:1', source, source);
        await runs.validatePlaybackCandidate('song.sl', source, source);

        expect(new Set(compiledUris.slice(0, -1))).toEqual(
            new Set([undefined]),
        );
        expect(compiledUris.at(-1)).toBe(pathToFileURL('/ws/song.sl').href);
    });

    it('reports the tempo and time signature a validated patch works out', async () => {
        const { runs } = slotRunsHarness();
        const source = [
            'const bpm = 45',
            'const beats = [3, 8]',
            '$setTempo(bpm * 2)',
            '$setTimeSignature(beats[0], beats[1])',
            'bass: $saw("c2")',
        ].join('\n');
        const { transport } = await runs.validatePlaybackCandidate(
            'song.sl',
            source,
            source,
        );
        expect(transport).toEqual({ denominator: 8, numerator: 3, tempo: 90 });
    });

    it('names a line of the live buffer when the run it validates was made from it', async () => {
        const { runs } = slotRunsHarness();
        const made = 'const k = -3\nlead: $sine($hzToV(k))';
        await expect(
            runs.validatePlaybackCandidate(
                'song.sl',
                made,
                `// one\n// two\n${made}`,
            ),
        ).rejects.toThrow(/Frequency must be positive.*\(line 4\)$/);
    });
});
