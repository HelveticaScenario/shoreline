import { describe, expect, it } from 'vitest';
import { patchRunSource } from '../hostCommittedControl';

const SLIDER = {
    bufferPath: 'song.sl',
    group: ['cut'],
    kind: 'slider' as const,
    label: 'cut',
    value: 900,
};

describe('patchRunSource', () => {
    it('patches the one slot holding the edited text when a comment repeats it', () => {
        const before = `const cut = $slider('cut', 500, 100, 2000)`;
        const after = `const cut = $slider('cut', 900, 100, 2000)`;
        const source = `// ${before}\n${before}\nbass: $saw('c2')\n`;
        expect(
            patchRunSource(
                source,
                { nextText: after, previousText: before },
                SLIDER,
                {},
            ),
        ).toBe(`// ${before}\n${after}\nbass: $saw('c2')\n`);
    });

    it('patches nothing when two slots hold the edited text', () => {
        const twice = `$setTempo(120)\n$setTempo(120)\n`;
        expect(
            patchRunSource(
                twice,
                { nextText: '$setTempo(121)', previousText: '$setTempo(120)' },
                SLIDER,
                {},
            ),
        ).toBeNull();
    });
});
