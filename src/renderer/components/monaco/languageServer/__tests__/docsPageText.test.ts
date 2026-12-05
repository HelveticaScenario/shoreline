import { expect, test, vi } from 'vitest';
import schemas from '@modular/core/schemas.json';
import {
    DOCS_PAGE_SCHEME,
    docsPageUri,
} from '../../../../../shared/dsl/docsIndex';
import { dslModules } from '../../../../../shared/dsl/dslModuleDocs';
import { GLOBAL_ENTRIES } from '../../../../../shared/dsl/globalDocs';
import { functionName } from '../../../../../shared/dsl/referenceDocs';
import type { Schemas } from '../../../../../shared/dsl/schemaTypeResolver';
import {
    DOCS_ALIASES,
    DSL_TYPE_NAMES,
} from '../../../../../shared/dsl/typeDocs';
import { VIDEO_CHAIN, VIDEO_DOCS } from '../../../../../shared/dsl/videoDocs';
import type { DocsTarget } from '../../../../../shared/languageTooling';
import { docsPageText, registerDocsPageText } from '../docsPageText';
import { fakeVscode } from './fakeVscode';

vi.mock('vscode', async () => (await import('./fakeVscode')).fakeVscode.module);

const module = (name: string, summary: string, description: string) => ({
    docs: { categories: [], description, examples: [], summary },
    name,
    outputs: [],
    paramsSchema: {
        properties: { cutoff: {}, input: {}, resonance: {} },
        required: ['input', 'cutoff'],
    },
    positionalArgs: [{ name: 'input' }, { name: 'cutoff' }],
    signalParams: [],
});

/** Two modules, one of them in a namespace. */
const SCHEMAS = [
    module('$lpf', 'Low-pass filter', 'Lets the lows through.'),
    module('$mi.ripples', 'Ripples filter', 'A filter with character.'),
] as unknown as Schemas;

test.each<[string, DocsTarget, string]>([
    [
        'a module page is its call and what it does',
        { name: '$lpf', symbolType: 'module' },
        '$lpf(input, cutoff, { resonance? })\n\nLets the lows through.',
    ],
    [
        'a namespace page lists its modules with their summaries',
        { name: '$mi', symbolType: 'namespace' },
        '$mi\n\n$mi.ripples: Ripples filter',
    ],
    [
        'a type page is its definition and description',
        { name: 'HZ', symbolType: 'type' },
        '`${number}hz` | `${number}Hz`\n\nA frequency string specifying a value in Hertz. Case-insensitive suffix "hz". Converted to 1V/oct voltage internally.',
    ],
    [
        'a video source page is its declaration and description',
        { name: '$v.hsv', symbolType: 'video' },
        'hsv(hue: VideoValue, saturation?: VideoValue, value?: VideoValue): VideoSignal;\n\nAn opaque color from hue, saturation and value.',
    ],
    [
        'a video chain method page is its declaration and description',
        { name: '.mult', symbolType: 'video' },
        'mult(b: VideoValue): VideoSignal;\n\nProduct with `b`.',
    ],
    [
        'an unknown name is the name alone',
        { name: '$nothing', symbolType: 'module' },
        '$nothing',
    ],
])('%s', (_, target, expected) => {
    expect(docsPageText(target, SCHEMAS)).toBe(expected);
});

test('every documented name has a page that says more than its name', () => {
    const all = schemas as unknown as Schemas;
    const targets: DocsTarget[] = [
        ...all.filter((s) => !s.name.startsWith('_')).map((s) => s.name),
        ...dslModules(all).map(functionName),
    ].map((name) => ({ name, symbolType: 'module' }));
    targets.push(
        ...GLOBAL_ENTRIES.map(({ name }): DocsTarget => ({
            name,
            symbolType: 'global',
        })),
        ...DSL_TYPE_NAMES.map((name): DocsTarget => ({
            name,
            symbolType: 'type',
        })),
        ...['$v', ...VIDEO_DOCS.map((d) => `$v.${d.name}`)].map(
            (name): DocsTarget => ({ name, symbolType: 'video' }),
        ),
        ...VIDEO_CHAIN.map((d): DocsTarget => ({
            name: `.${d.name}`,
            symbolType: 'video',
        })),
        ...Object.values(DOCS_ALIASES),
    );
    const bare = targets.filter(
        (target) => docsPageText(target, all).length <= target.name.length,
    );
    expect(bare).toEqual([]);
});

test('serves the pages the server points at', () => {
    const register = vi.spyOn(
        fakeVscode.module.workspace,
        'registerTextDocumentContentProvider',
    );
    registerDocsPageText(SCHEMAS);
    const [scheme, provider] = register.mock.calls[0] as unknown as [
        string,
        { provideTextDocumentContent(uri: unknown): string | null },
    ];
    expect(scheme).toBe(DOCS_PAGE_SCHEME);
    const read = (uri: string) =>
        provider.provideTextDocumentContent(fakeVscode.module.Uri.parse(uri));
    expect(read(docsPageUri({ name: '$lpf', symbolType: 'module' }))).toBe(
        '$lpf(input, cutoff, { resonance? })\n\nLets the lows through.',
    );
    expect(read('file:///song.sl.mts')).toBeNull();
});
