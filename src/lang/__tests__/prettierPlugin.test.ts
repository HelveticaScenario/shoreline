import * as prettier from 'prettier';
import { describe, expect, test } from 'vitest';
import {
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
} from '@shoreline/prettier-plugin';

async function fmt(
    source: string,
    options: Record<string, unknown> = {},
): Promise<string> {
    return prettier.format(source, {
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PRETTIER_PLUGINS,
        semi: false,
        singleQuote: true,
        tabWidth: 4,
        ...options,
    });
}

describe('@shoreline/prettier-plugin', () => {
    test('preserves untyped and typed := and is idempotent', async () => {
        const input = [
            "bass$sc: $saw(seq := $`<0 4 9 2>`.scale('a1')).amp($perc(seq))",
            "lead: $sine(p: Pattern := $('c e g'))",
        ].join('\n');
        const first = await fmt(input);
        expect(first).toContain('seq := $`<0 4 9 2>`');
        expect(first).toContain('p: Pattern := $(');
        expect(await fmt(first)).toBe(first);
    });

    test('canonicalizes track mute/solo prefix order on Format Document', async () => {
        expect((await fmt('_S_kick$2: $saw(1)')).trim()).toBe(
            'S__kick$2: $saw(1)',
        );
        expect((await fmt('s_lead: $sine(2)')).trim()).toBe('S_lead: $sine(2)');
        expect((await fmt('s__pad: $saw(3)')).trim()).toBe('S__pad: $saw(3)');
    });

    test('supports single, double, and backtick quote styles', async () => {
        const src =
            'const a = "hello"\nconst b = `world`\nconst c = $`c e g`\n';
        expect(await fmt(src, { quotes: 'single' })).toBe(
            "const a = 'hello'\nconst b = 'world'\nconst c = $`c e g`\n",
        );
        expect(await fmt(src, { quotes: 'double' })).toBe(
            'const a = "hello"\nconst b = "world"\nconst c = $`c e g`\n',
        );
        expect(await fmt(src, { quotes: 'backtick' })).toBe(
            'const a = `hello`\nconst b = `world`\nconst c = $`c e g`\n',
        );
    });

    test('keeps .wet(...) on same line when wetOnSameLine is true and breaks when false', async () => {
        const src =
            "$saw('c3').lpf('800hz', 2).wet(2).plate({ decay: 4, size: 3 }).wet(1).delay(0.25)\n";
        const on = await fmt(src, { printWidth: 40, wetOnSameLine: true });
        expect(on).toContain(".lpf('800hz', 2).wet(2)");
        expect(on).toContain('.plate({ decay: 4, size: 3 }).wet(1)');
        expect(await fmt(on, { printWidth: 40, wetOnSameLine: true })).toBe(on);

        const off = await fmt(src, { printWidth: 40, wetOnSameLine: false });
        expect(off).not.toContain(').wet(2)');
        expect(off).toContain('\n    .wet(2)');
    });

    test('formats TypeScript types, generics, interfaces, and comments', async () => {
        const src = [
            '// top comment',
            'type Fn<T extends number = 1> = (x: T) => T',
            'interface Opts { gain: number; pan?: number }',
            'const KEY = (octave?: number): string => `a${octave}(dorian)`',
        ].join('\n');
        const out = await fmt(src);
        expect(out).toContain('// top comment');
        expect(out).toContain('type Fn<T extends number = 1> = (x: T) => T');
        expect(await fmt(out)).toBe(out);
    });
});
