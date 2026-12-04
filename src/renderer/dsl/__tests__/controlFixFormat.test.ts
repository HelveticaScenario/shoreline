import { describe, expect, test } from 'vitest';

import * as prettier from 'prettier/standalone';

import {
    formatDsl,
    resolvePrettierOptions,
} from '../../components/monaco/formattingProvider';
import {
    SHORELINE_PARSER,
    SHORELINE_PLUGINS,
} from '../../components/monaco/shorelinePrettier';
import { codeStyleFromPrettier } from '../listEdits';
import { formatControlQuickFix } from '../controlFixFormat';
import {
    addFix,
    apply,
    fixesAt,
    sliderBeforeCaret,
} from './controlQuickFixHarness';

describe('formatControlQuickFix — layout', () => {
    const PRETTIER = {
        bracketSpacing: true,
        printWidth: 80,
        semi: true,
        singleQuote: true,
        tabWidth: 2,
        trailingComma: 'all' as const,
        useTabs: false,
    };

    async function formattedAdd(
        text: string,
        param: string,
        options: Record<string, unknown> = {},
    ) {
        const { source, fixes } = fixesAt(text);
        const fix = await formatControlQuickFix(source, addFix(fixes, param), {
            ...PRETTIER,
            ...options,
        });
        return { fix, out: apply(source, fix), source };
    }

    /** What Format Document prints for the same patch. */
    async function documentFormat(
        text: string,
        options: Record<string, unknown> = {},
    ) {
        return (
            await prettier.format(text, {
                ...PRETTIER,
                ...options,
                endOfLine: text.includes('\r\n') ? 'crlf' : 'lf',
                parser: SHORELINE_PARSER,
                plugins: SHORELINE_PLUGINS,
            })
        ).trimEnd();
    }

    test('the edited statement matches Format Document', async () => {
        const { out } = await formattedAdd(
            `$pulse('a3', {\n  width: 2,\n  sync: 4|\n}).track();`,
            'pwm',
        );
        expect(out).toBe(await documentFormat(out));
        expect(out).toContain(`  pwm: $slider('pwm', 0, -5, 5),\n`);
    });

    test('the caret lands just past the inserted control', async () => {
        const { out, fix } = await formattedAdd(
            `$pulse('a3', { width: 2.5| }).track();`,
            'phaseOffset',
            { printWidth: 40 },
        );
        const at = fix.span.start + fix.caretOffset;
        expect(
            out.slice(out.lastIndexOf('$slider(', at), at).replace(/\s/g, ''),
        ).toBe(`$slider('phaseOffset',0,0,1,)`);
    });

    test('a nested statement keeps its indentation', async () => {
        const { out } = await formattedAdd(
            `function f() {\n    $pulse('a3', {\n        width: 2,|\n    }).track();\n}`,
            'pwm',
            { tabWidth: 4 },
        );
        expect(out).toBe(
            `function f() {\n    $pulse('a3', {\n        width: 2,\n        pwm: $slider('pwm', 0, -5, 5),\n    }).track();\n}`,
        );
    });

    test('tabs and trailingComma none follow the options', async () => {
        const { out } = await formattedAdd(
            `function f() {\n\tconst s = $pulse('a3', { width: 2.5| });\n}`,
            'phaseOffset',
            { printWidth: 40, trailingComma: 'none', useTabs: true },
        );
        const options = {
            printWidth: 40,
            trailingComma: 'none',
            useTabs: true,
        };
        expect(out).toBe(await documentFormat(out, options));
        expect(out).toContain(`\t\tphaseOffset: $slider(\n`);
        expect(out).toContain(`\t\t\t1\n\t\t)\n\t});`);
    });

    test('comments in the edited object survive', async () => {
        const { out } = await formattedAdd(
            `$pulse('a3', {\n  sync: 4, // note|\n  width: 1 /* x */,\n}).track();`,
            'pwm',
        );
        expect(out).toContain('// note');
        expect(out).toContain('/* x */');
        expect(out).toContain(`pwm: $slider('pwm', 0, -5, 5)`);
    });

    test('only the edited statement is reformatted', async () => {
        const { out } = await formattedAdd(
            `const   a  =  1\n$pulse('a3', {width: 2.5|}).track()\nconst   b  =  2`,
            'pwm',
        );
        expect(out).toBe(
            `const   a  =  1\n$pulse('a3', { width: 2.5, pwm: $slider('pwm', 0, -5, 5) }).track();\nconst   b  =  2`,
        );
    });

    test.each(['out', 'bass$2'])(
        'a statement under the %s: track label matches Format Document',
        async (label) => {
            const { out, fix } = await formattedAdd(
                `${label}: $saw('c3').lpf($pulse('a3', { width: 2| })).delay('1/8', { feedback: 3 }).wet(2).plate().wet(1)`,
                'pwm',
            );
            expect(out).toBe(await documentFormat(out));
            expect(out.startsWith(`${label}: $saw('c3')`)).toBe(true);
            const control = `$slider('pwm', 0, -5, 5)`;
            expect(
                out.slice(
                    fix.span.start + fix.controlOffset,
                    fix.span.start + fix.caretOffset,
                ),
            ).toBe(control);
        },
    );

    test('a labelled statement inside a block keeps its indentation', async () => {
        const { out } = await formattedAdd(
            `{
  out: $pulse('a3', {width: 2.5|}).track()
}`,
            'pwm',
        );
        expect(out).toBe(
            `{
  out: $pulse('a3', { width: 2.5, pwm: $slider('pwm', 0, -5, 5) }).track();
}`,
        );
    });

    test.each([
        `do { $pulse('a3', {width: 2|}).track() } while (false)`,
        `switch (1) { case 1: $pulse('a3', {width: 2|}).track() }`,
        `throw $pulse('a3', {width: 2|})`,
    ])('any statement kind matches Format Document: %s', async (text) => {
        const { out, fix } = await formattedAdd(text, 'pwm');
        expect(out).toBe(await documentFormat(out));
        expect(
            out.slice(
                fix.span.start + fix.controlOffset,
                fix.span.start + fix.caretOffset,
            ),
        ).toBe(`$slider('pwm', 0, -5, 5)`);
    });

    test('CRLF sources keep CRLF and an exact caret', async () => {
        const { out, fix } = await formattedAdd(
            `$pulse('a3', {\r\n  width: 2 // note|\r\n}).track();\r\n`,
            'pwm',
        );
        expect(out).not.toMatch(/[^\r]\n/);
        const at = fix.span.start + fix.caretOffset;
        expect(out.slice(out.lastIndexOf('$slider(', at), at)).toBe(
            `$slider('pwm', 0, -5, 5)`,
        );
    });

    test('a statement with a syntax error keeps the checked raw edit', async () => {
        const text = `$pulse('a3', { width: 2.5| }).track(\n$noise('white').track();`;
        const { source, fixes } = fixesAt(text);
        const raw = addFix(fixes, 'pwm');
        const fix = await formatControlQuickFix(source, raw, PRETTIER);
        expect(fix).toBe(raw);
        expect(apply(source, fix)).toContain(
            `{ width: 2.5, pwm: $slider('pwm', 0, -5, 5) }`,
        );
    });

    test('a multi-line template literal is never reindented', async () => {
        const text = `function f() {\n  $pulse('a3', { width: 2.5| }).track(\`a\nb\`);\n}`;
        const { source, fixes } = fixesAt(text);
        const raw = addFix(fixes, 'pwm');
        const fix = await formatControlQuickFix(source, raw, PRETTIER);
        expect(apply(source, fix)).toContain('`a\nb`');
    });

    describe('backtick quotes', () => {
        const config = { quotes: 'backtick' as const };
        const options = resolvePrettierOptions(config);

        async function backtickAdd(text: string, param: string) {
            const { source, fixes } = fixesAt(
                text,
                codeStyleFromPrettier(options),
            );
            const fix = await formatControlQuickFix(
                source,
                addFix(fixes, param),
                options,
            );
            return { fix, out: apply(source, fix), source };
        }

        test('the edited statement matches Format Document', async () => {
            const { out } = await backtickAdd(
                'const s = $pulse(`a3`, { width: 2,   sync: 4| })',
                'pwm',
            );
            expect(out).toBe(await formatDsl(out, config));
            expect(out).toContain('pwm: $slider(`pwm`, 0, -5, 5)');
        });

        test('quoted strings print as template literals around the control', async () => {
            const { out, fix, source } = await backtickAdd(
                `const s = $pulse('a3', { width: 2,   sync: 4| })`,
                'pwm',
            );
            expect(out).toBe(await formatDsl(out, config));
            expect(out).toContain('$pulse(`a3`');
            expect(sliderBeforeCaret(source, fix)).toBe(
                '$slider(`pwm`, 0, -5, 5)',
            );
        });
    });
});

describe('formatControlQuickFix — .wet', () => {
    const SOURCE = `$pulse('a3', { width: 2| }).lpf('800hz').delay('1/8', { feedback: 3 }).wet(2).plate().wet(1).track()`;

    async function formatted(wetOnSameLine: boolean) {
        const { source, fixes } = fixesAt(SOURCE);
        const fix = await formatControlQuickFix(source, addFix(fixes, 'pwm'), {
            printWidth: 60,
            semi: false,
            singleQuote: true,
            tabWidth: 2,
            trailingComma: 'all',
            wetOnSameLine,
        });
        return apply(source, fix);
    }

    test('keeps .wet on the line of the effect it mixes', async () => {
        expect(await formatted(true)).toBe(
            [
                `$pulse('a3', {`,
                `  width: 2,`,
                `  pwm: $slider('pwm', 0, -5, 5),`,
                `})`,
                `  .lpf('800hz')`,
                `  .delay('1/8', { feedback: 3 }).wet(2)`,
                `  .plate().wet(1)`,
                `  .track()`,
            ].join('\n'),
        );
    });

    test('wetOnSameLine: false puts .wet on its own line', async () => {
        expect(await formatted(false)).toContain(
            `  .delay('1/8', { feedback: 3 })\n  .wet(2)\n  .plate()\n  .wet(1)\n`,
        );
    });
});
