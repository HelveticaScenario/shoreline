import { describe, expect, it } from 'vitest';
import { exec } from './videoExec';

const compiled = (source: string) => exec(source).video!;

describe('the pass that stores a frame delay', () => {
    it('is the screen for a delay the picture reads, even one a preview reads too', () => {
        const { delays, previews, screen } = compiled(`
            const v = $v.feedback((prev) => prev.preview().hue(0.1)).out();
        `);
        expect(screen!.delays).toEqual(['v/1/1']);
        expect(delays).toBeNull();
        expect(previews[0].pass.delays).toEqual([]);
        expect(previews[0].pass.textures).toEqual([
            { kind: 'delay', key: 'v/1/1' },
        ]);
    });

    it('is a pass of its own for a delay only previews read', () => {
        const { delays, previews, screen } = compiled(`
            const a = $v.feedback((prev) => prev.hue(0.1)).preview();
            const b = $v.osc(4).out();
        `);
        expect(screen!.delays).toEqual([]);
        expect(screen!.textures).toEqual([]);
        expect(delays!.delays).toEqual(['a/1/1']);
        expect(delays!.textures).toEqual([{ kind: 'delay', key: 'a/1/1' }]);
        expect(previews[0].pass.delays).toEqual([]);
    });

    it('stores a delay for a patch with only $v.toCV', () => {
        const { delays, screen } = compiled(`
            const level = $v.osc(4).frameDelay(1).toCV();
        `);
        expect(screen).toBeNull();
        expect(delays!.delays).toEqual(['level/1/1']);
    });

    it('is the screen for a delay read only through another delay it stores', () => {
        const { delays, screen } = compiled(`
            const inner = $v.feedback((prev) => prev.hue(0.1));
            const v = $v.feedback((prev) => $v.mix(prev, inner)).out();
        `);
        expect(screen!.delays.toSorted()).toEqual(['inner/1/1', 'v/1/1']);
        expect(delays).toBeNull();
    });

    it('is none for a delay nothing drawn reads', () => {
        const patch = (unused: string) => `
            ${unused}
            const v = $v.osc(4).out();
        `;
        expect(
            compiled(
                patch(`const unused = $v.feedback((prev) => prev.hue(0.1));`),
            ),
        ).toEqual(compiled(patch('')));
    });
});

describe('the key of a frame delay', () => {
    const base = `
        const trail = $v.feedback((prev) => prev.hue(0.1));
        const slow = $v.osc(4).frameDelay(2);
        const v = $v.mix(trail, slow).out();
    `;
    const keys = (source: string) => compiled(source).screen!.delays.toSorted();

    it('names the binding, the call within it, and the frame', () => {
        expect(keys(base)).toEqual(['slow/1/1', 'slow/1/2', 'trail/1/1']);
    });

    it('stays the same when other code is inserted or the bindings are reordered', () => {
        expect(
            keys(`
                const wash = $v.feedback((prev) => prev.hue(0.3)).preview();
                ${base}
            `),
        ).toEqual(keys(base));
        expect(
            keys(`
                const slow = $v.osc(4).frameDelay(2);
                const trail = $v.feedback((prev) => prev.hue(0.1));
                const v = $v.mix(trail, slow).out();
            `),
        ).toEqual(keys(base));
    });

    it('stays the same for the frames a longer delay shares with a shorter one', () => {
        const delayed = (frames: number) =>
            keys(`const v = $v.osc(4).frameDelay(${frames}).out();`);
        expect(delayed(3)).toEqual(['v/1/1', 'v/1/2', 'v/1/3']);
        expect(delayed(4)).toEqual([...delayed(3), 'v/1/4']);
    });

    it('counts the calls of one binding apart', () => {
        expect(
            keys(`
                const v = $v.mix(
                    $v.feedback((prev) => prev.hue(0.1)),
                    $v.feedback((prev) => prev.hue(0.2)),
                ).out();
            `),
        ).toEqual(['v/1/1', 'v/2/1']);
    });

    it.each([
        ['nothing', ''],
        ['an audio scope', `$sine('c2').scope();`],
        ['a preview', `$v.osc(2).preview();`],
        ['an if', `if (true) { $sine('c2').scope(); }`],
    ])('stays the same in a bare statement with %s above it', (_, above) => {
        expect(
            keys(`
                ${above}
                $v.feedback((prev) => prev.hue(0.1)).out();
            `),
        ).toEqual(['stmt:top/1/1']);
    });

    it('counts the calls of bare statements together', () => {
        const { delays, screen } = compiled(`
            $v.osc(4).frameDelay(1).preview();
            $v.osc(2).frameDelay(1).out();
        `);
        expect(delays!.delays).toEqual(['stmt:top/1/1']);
        expect(screen!.delays).toEqual(['stmt:top/2/1']);
    });
});

describe('an edit to one pass', () => {
    const patch = (preview: string, picture = `$v.osc(4)`) => `
        const rate = $slider('Rate', 1, 0, 5);
        const signal = $sine('440hz');
        const seen = ${preview}.preview();
        const v = $v.feedback((prev) => $v.mix(prev, ${picture})).out();
    `;

    it('leaves the shaders of the others as they are', () => {
        const before = compiled(patch(`$v.osc(2)`));
        const after = compiled(patch(`$v.osc(rate, signal).hue(0.2)`));
        expect(after.screen!.wgsl).toBe(before.screen!.wgsl);
        expect(after.previews[0].pass.wgsl).not.toBe(
            before.previews[0].pass.wgsl,
        );
    });

    it('leaves the others as they are though it renumbers the slots they read', () => {
        const before = compiled(patch(`$v.osc(2)`, `$v.osc(rate)`));
        const after = compiled(patch(`$v.osc(signal)`, `$v.osc(rate)`));
        expect(before.screen!.slots).not.toEqual(after.screen!.slots);
        expect(after.screen!.wgsl).toBe(before.screen!.wgsl);
    });
});

describe('the limits of a pass', () => {
    const loops = (name: string, count: number) => `
        const ${name} = Array.from({ length: ${count} }, (_, k) =>
            $v.feedback((prev) => prev.hue(k / 10)),
        ).reduce((a, b) => $v.mix(a, b));
    `;

    it('hold for each pass on its own', () => {
        const { delays, screen } = compiled(`
            ${loops('a', 7)}
            ${loops('b', 7)}
            const v = a.out();
            const seen = b.preview();
        `);
        expect(screen!.delays).toHaveLength(7);
        expect(delays!.delays).toHaveLength(7);
    });

    it('name the line of the call that stores one frame too many', () => {
        const delayed = (end: string) =>
            [
                `const unused = $v.osc(2).frameDelay(7)`,
                `const a = $v.osc(4)`,
                `const w = a.frameDelay(4)`,
                `const z = w.frameDelay(4)`,
                `const x = z.frameDelay(1)${end}`,
            ].join('\n');
        expect(() => exec(delayed('.out()'))).toThrow(
            /: the picture stores 9 frames .* \(line 4\)$/,
        );
        expect(() => exec(delayed('.preview()'))).toThrow(
            /: a delay outside the picture stores 9 frames .* \(line 4\)$/,
        );
        expect(() =>
            exec(
                [
                    `const loop = $v.feedback((prev) => prev.hue(0.1))`,
                    `const a = loop.frameDelay(6)`,
                    `const b = $v.buffer()`,
                    `const v = a.add(b.read())`,
                    `const w = v.write(b).out()`,
                ].join('\n'),
            ),
        ).toThrow(/: the picture stores 8 frames .* \(line 5\)$/);
    });

    it('name the pass that breaks one', () => {
        expect(() => exec(`${loops('a', 8)} const v = a.out();`)).toThrow(
            /: the picture stores 8 frames and can store at most 7;/,
        );
        expect(() => exec(`${loops('a', 8)} const v = a.preview();`)).toThrow(
            /: a delay outside the picture stores 8 frames and can store at most 7;/,
        );
        const blurs = `$v.osc(4).blur().blur().blur()`;
        expect(() => exec(`const v = ${blurs}.out();`)).toThrow(
            /: the picture costs \d+ evaluations per pixel/,
        );
        expect(() => exec(`const v = ${blurs}.preview();`)).toThrow(
            /: a preview costs \d+ evaluations per pixel/,
        );
        expect(() => exec(`const v = ${blurs}.toCV();`)).toThrow(
            /: \$v\.toCV costs \d+ evaluations per pixel/,
        );
    });
});
