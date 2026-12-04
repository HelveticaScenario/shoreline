import { describe, expect, test } from 'vitest';
import { LineIndex } from '@shoreline/lang';
import { DocRewriter } from '../docRewriter';
import { getRealDeclarations } from './lspTestHarness';

const declarations = getRealDeclarations();
const { libSource } = declarations;
const rewriter = new DocRewriter();
rewriter.update(declarations);

const LIB = 'file:///c%3A/Users/me/o%28b%29/shoreline.d.ts';

const rewrite = (markdown: string, quotes: 'single' | 'double' = 'single') =>
    rewriter.rewriteMarkdown(markdown, LIB, quotes);

/** The place of a declaration's name, as tsc's links write it. */
function placeOf(declaration: string): string {
    const name = declaration.split(' ').at(-1)!;
    const at = libSource.indexOf(declaration) + declaration.length;
    const { character, line } = new LineIndex(libSource).positionAt(
        at - name.length,
    );
    return `${line + 1},${character + 1}-${line + 1},${character + 1 + name.length}`;
}

const docsLink = (text: string, name: string, symbolType: string) =>
    `[${text}](command:shoreline.openDocs?${encodeURIComponent(
        JSON.stringify([{ name, symbolType }]),
    )})`;

describe('links', () => {
    test.each([
        ['function $saw', '$saw', 'module'],
        ['interface Collection', 'Collection', 'type'],
    ])('to %s open its Docs page', (declaration, name, symbolType) => {
        const link = `[${name}](${LIB}#${placeOf(declaration)})`;
        expect(rewrite(`Like ${link}.`)).toBe(
            `Like ${docsLink(name, name, symbolType)}.`,
        );
    });

    test('keep the text they are written with', () => {
        const at = placeOf('function $saw');
        expect(rewrite(`[a \`saw\`](${LIB}#${at})`)).toBe(
            docsLink('a `saw`', '$saw', 'module'),
        );
    });

    test('to any other file are plain text', () => {
        expect(
            rewrite('[Map](file:///lib/lib.es2015.d.ts#17,11-17,14) and more'),
        ).toBe('Map and more');
        expect(
            rewrite('[kick](file:///c%3A/Users/me/patches/a.ts#2,1-2,5)'),
        ).toBe('kick');
    });

    test('may have brackets in their text', () => {
        const saw = `${LIB}#${placeOf('function $saw')}`;
        const map = 'file:///lib/lib.es2015.d.ts#17,11-17,14';
        expect(
            rewrite(
                `See [x] [a [x] b](${saw}), [\`c[0]\`](${saw}), [m [a](b)](${map}), [p ] q](${map}) or [$saw](${saw}).`,
            ),
        ).toBe(
            `See [x] ${docsLink('a \\[x\\] b', '$saw', 'module')}, ${docsLink('`c[0]`', '$saw', 'module')}, m \\[a\\](b), p \\] q or ${docsLink('$saw', '$saw', 'module')}.`,
        );
    });

    test('to the web stay', () => {
        const link = '[site](https://example.com/a#1,1-1,2)';
        expect(rewrite(link)).toBe(link);
    });
});

test("an example with no fence of its own is code that follows the user's quotes", () => {
    expect(rewrite("*@example*\n```tsx\n$saw('c2')\n```", 'double')).toBe(
        '*@example*\n```js\n$saw("c2")\n```',
    );
});

test('code that does not parse is left as it is', () => {
    const markdown = '```js\n$saw("c2") # b\n```';
    expect(rewrite(markdown, 'double')).toBe(markdown);
});

test.each([
    ['__sl_t0', true],
    ['__sl_track(index: number)', true],
    ['__SlTap', true],
    ['__busRoot', true],
    ['_clockOutputs', true],
    ['_clockOutputsOf', true],
    ['$saw', false],
    ['_gate', false],
    ['__mine', false],
])('%s is internal: %s', (name, internal) => {
    expect(rewriter.isInternalName(name)).toBe(internal);
});
