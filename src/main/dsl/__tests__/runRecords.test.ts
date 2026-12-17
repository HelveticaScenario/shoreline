import { expect, test } from 'vitest';
import { loadWav, runPatch, wordAt } from './runPatch';

test('a run records the channels of each call that could not be known before', () => {
    const source = [
        "kick: $sampler('/kick.wav', $`c e`)",
        "drum: $sampler('/stereo.wav', $`c`)",
    ].join('\n');
    const { moduleChannels } = runPatch(source, { loaders: { wav: loadWav } });
    expect(
        moduleChannels.map(({ callAnchor, channels, module }) => [
            source.slice(0, callAnchor).split('\n').length,
            wordAt(source, callAnchor),
            module,
            channels,
        ]),
    ).toEqual([
        [1, '$sampler', '$sampler', 'mono'],
        [2, '$sampler', '$sampler', 'stereo'],
    ]);
});
