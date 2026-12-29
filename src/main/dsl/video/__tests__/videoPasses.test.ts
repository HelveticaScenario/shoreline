import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

const compiled = (source: string) => exec(source).video!;
/** The pass that draws the lowest track. */
const lowest = (source: string) => compiled(source).tracks[0].pass;

describe('the pass that stores a frame delay', () => {
    it('is a track for a delay it reads, even one a preview reads too', () => {
        const { delays, previews, tracks } = compiled(`
            v: $v.osc(4).frameDelay().preview().hue(0.1);
        `);
        expect(tracks[0].pass.delays).toEqual(['v/1/1']);
        expect(delays).toBeNull();
        expect(previews[0].pass.delays).toEqual([]);
        expect(previews[0].pass.textures).toEqual([
            { kind: 'delay', key: 'v/1/1' },
        ]);
    });

    it('is a pass of its own for a delay only previews read', () => {
        const { delays, previews, tracks } = compiled(`
            const a = $v.osc(2).frameDelay(2).preview();
            b: $v.osc(4);
        `);
        expect(tracks[0].pass.delays).toEqual([]);
        expect(tracks[0].pass.textures).toEqual([]);
        expect(delays!.delays.toSorted()).toEqual(['a/1/1', 'a/1/2']);
        expect(delays!.textures).toEqual([{ kind: 'delay', key: 'a/1/1' }]);
        expect(previews[0].pass.delays).toEqual([]);
    });

    it('stores a delay for a patch with only $v.toCV', () => {
        const { delays, tracks } = compiled(`
            const level = $v.osc(4).frameDelay(1).toCV();
        `);
        expect(tracks).toEqual([]);
        expect(delays!.delays).toEqual(['level/1/1']);
    });

    it('is a track for a delay read only through another delay it stores', () => {
        const { delays, tracks } = compiled(`
            const inner = $v.osc(4).frameDelay();
            v: inner.hue(0.1).frameDelay();
        `);
        expect(tracks[0].pass.delays.toSorted()).toEqual([
            'inner/1/1',
            'v/1/1',
        ]);
        expect(delays).toBeNull();
    });

    it('is none for a delay nothing drawn reads', () => {
        const patch = (unused: string) => `
            ${unused}
            v: $v.osc(4);
        `;
        expect(
            compiled(patch(`const unused = $v.osc(2).frameDelay();`)),
        ).toEqual(compiled(patch('')));
    });
});

describe('the key of a frame delay', () => {
    const base = `
        const late = $v.osc(2).frameDelay();
        const slow = $v.osc(4).frameDelay(2);
        v: $v.mix(late, slow);
    `;
    const keys = (source: string) => lowest(source).delays.toSorted();

    it('names the binding, the call within it, and the frame', () => {
        expect(keys(base)).toEqual(['late/1/1', 'slow/1/1', 'slow/1/2']);
    });

    it('stays the same when other code is inserted or the bindings are reordered', () => {
        expect(
            keys(`
                const wash = $v.osc(3).frameDelay().preview();
                ${base}
            `),
        ).toEqual(keys(base));
        expect(
            keys(`
                const slow = $v.osc(4).frameDelay(2);
                const late = $v.osc(2).frameDelay();
                v: $v.mix(late, slow);
            `),
        ).toEqual(keys(base));
    });

    it('stays the same for the frames a longer delay shares with a shorter one', () => {
        const delayed = (frames: number) =>
            keys(`v: $v.osc(4).frameDelay(${frames});`);
        expect(delayed(3)).toEqual(['v/1/1', 'v/1/2', 'v/1/3']);
        expect(delayed(4)).toEqual([...delayed(3), 'v/1/4']);
    });

    it('counts the calls of one binding apart', () => {
        expect(
            keys(`
                v: $v.mix(
                    $v.osc(1).frameDelay(),
                    $v.osc(2).frameDelay(),
                );
            `),
        ).toEqual(['v/1/1', 'v/2/1']);
    });

    it.each([
        ['nothing', ''],
        ['an audio scope', `$sine('c2').scope();`],
        ['a preview', `$v.osc(2).preview();`],
        ['an if', `if (true) { $sine('c2').scope(); }`],
    ])('stays the same in a bare statement with %s above it', (_, above) => {
        const { delays } = compiled(`
            ${above}
            $v.osc(4).frameDelay().preview();
        `);
        expect(delays!.delays).toEqual(['stmt:top/1/1']);
    });

    it('counts the calls of bare statements together', () => {
        const { delays } = compiled(`
            $v.osc(4).frameDelay().preview();
            $v.osc(2).frameDelay().preview();
        `);
        expect(delays!.delays.toSorted()).toEqual([
            'stmt:top/1/1',
            'stmt:top/2/1',
        ]);
    });
});

describe('an edit to one pass', () => {
    const patch = (preview: string, picture = `$v.osc(4)`) => `
        const rate = $slider('Rate', 1, 0, 5);
        const signal = $sine('440hz');
        const seen = ${preview}.preview();
        v: $v.osc(3).frameDelay().mix(${picture});
    `;

    it('leaves the shaders of the others as they are', () => {
        const before = compiled(patch(`$v.osc(2)`));
        const after = compiled(patch(`$v.osc(rate, signal).hue(0.2)`));
        expect(after.tracks[0].pass.wgsl).toBe(before.tracks[0].pass.wgsl);
        expect(after.previews[0].pass.wgsl).not.toBe(
            before.previews[0].pass.wgsl,
        );
    });

    it('leaves the others as they are though it renumbers the slots they read', () => {
        const before = compiled(patch(`$v.osc(2)`, `$v.osc(rate)`));
        const after = compiled(patch(`$v.osc(signal)`, `$v.osc(rate)`));
        expect(before.tracks[0].pass.slots).not.toEqual(
            after.tracks[0].pass.slots,
        );
        expect(after.tracks[0].pass.wgsl).toBe(before.tracks[0].pass.wgsl);
    });
});

describe('the limits of a pass', () => {
    const delayed = (name: string, count: number) => `
        const ${name} = Array.from({ length: ${count} }, (_, k) =>
            $v.osc(k).frameDelay(),
        ).reduce((a, b) => $v.mix(a, b), $v.osc(4));
    `;

    it('hold for each pass on its own', () => {
        const { delays, tracks } = compiled(`
            ${delayed('a', 7)}
            ${delayed('b', 7)}
            v: a;
            const seen = b.preview();
        `);
        expect(tracks[0].pass.delays).toHaveLength(7);
        expect(delays!.delays).toHaveLength(7);
    });

    it('name the line of the call that stores one frame too many', () => {
        const chained = (last: string) =>
            [
                `const unused = $v.osc(2).frameDelay(7)`,
                `const a = $v.osc(4)`,
                `const w = a.frameDelay(4)`,
                `const z = w.frameDelay(4)`,
                last,
            ].join('\n');
        expect(() => exec(chained(`x: z.frameDelay(1)`))).toThrow(
            /: track x stores 9 frames .* \(line 4\)$/,
        );
        expect(() => exec(chained(`z.frameDelay(1).preview()`))).toThrow(
            /: a delay outside any track stores 9 frames .* \(line 4\)$/,
        );
    });

    it('name the pass that breaks one', () => {
        expect(() => exec(`${delayed('a', 8)} v: a;`)).toThrow(
            /: track v stores 8 frames and can store at most 7;/,
        );
        expect(() => exec(`${delayed('a', 8)} const v = a.preview();`)).toThrow(
            /: a delay outside any track stores 8 frames and can store at most 7;/,
        );
        const blurs = `$v.osc(4).blur().blur().blur()`;
        expect(() => exec(`v: ${blurs};`)).toThrow(
            /: track v costs \d+ evaluations per pixel/,
        );
        expect(() => exec(`const v = ${blurs}.preview();`)).toThrow(
            /: a preview costs \d+ evaluations per pixel/,
        );
        expect(() => exec(`const v = ${blurs}.toCV();`)).toThrow(
            /: \$v\.toCV costs \d+ evaluations per pixel/,
        );
    });
});
