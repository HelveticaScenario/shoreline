import schemas from '@modular/core/schemas.json';
import type { ModuleSchema } from '@modular/core';
import { DEFAULT_PATCH } from '../../shared/defaultPatch';
import { GUIDE_SOURCES } from '../../renderer/docs/guide/guideSources';
import { dslModules } from '../../shared/dsl/dslModuleDocs';
import { GLOBAL_ENTRIES } from '../../shared/dsl/globalDocs';
import {
    allExamples,
    functionToReferenceEntry,
    type DocContent,
    type DocExample,
} from '../../shared/dsl/referenceDocs';
import { TYPE_DOCS } from '../../shared/dsl/typeDocs';
import {
    VIDEO_CHAIN_EXAMPLES,
    VIDEO_DOCS,
    VIDEO_INTRO,
} from '../../shared/dsl/videoDocs';

/**
 * The patches in `markdown`'s code blocks, whatever language each one names
 * but `ts`, which fences a song script.
 */
export function fencedExamples(markdown: string): string[] {
    return [
        ...markdown.matchAll(
            /^[ \t]*```([^`\r\n]*)\r?\n([\s\S]*?)^[ \t]*```[ \t]*\r?$/gm,
        ),
    ]
        .filter(([, info]) => info.trim() !== 'ts')
        .map(([, , code]) => code.trimEnd());
}

const titled = (
    entries: readonly { name: string; docs: DocContent }[],
): DocExample[] =>
    entries.flatMap(({ docs, name }) =>
        allExamples(docs).map(({ code, title }) => ({
            code,
            title: `${name}: ${title}`,
        })),
    );

const numbered = (name: string, codes: readonly string[]): DocExample[] =>
    codes.map((code, i) => ({ code, title: `${name}: ${i + 1}` }));

const modules = schemas as ModuleSchema[];

const ofModules = titled([
    ...modules,
    ...dslModules(modules).map(functionToReferenceEntry),
]);

const ofOthers = [
    { code: DEFAULT_PATCH, title: 'the default patch' },
    ...Object.values(TYPE_DOCS).flatMap(({ examples, methods = [], name }) => [
        ...numbered(name, examples),
        ...methods.flatMap(({ example, name: method }) =>
            example ? [{ code: example, title: `${name}.${method}` }] : [],
        ),
    ]),
    ...titled(GLOBAL_ENTRIES),
    ...numbered('$v', VIDEO_INTRO.examples),
    ...numbered('$v chains', VIDEO_CHAIN_EXAMPLES),
    ...VIDEO_DOCS.flatMap(({ examples, name }) =>
        numbered(`$v.${name}`, examples),
    ),
];

const ofGuide = Object.entries(GUIDE_SOURCES).flatMap(([chapter, source]) =>
    numbered(chapter, fencedExamples(source)),
);

/** Every example the Docs panel and the guide show. */
export const DOC_EXAMPLES: readonly DocExample[] = [
    ...ofModules,
    ...ofOthers,
    ...ofGuide,
];

/** Every module's examples, formatted as Format Document prints them. */
export const MODULE_EXAMPLES: readonly string[] = ofModules.map(
    ({ code }) => code,
);

/** The examples of everything the Docs panel shows beside the modules. */
export const OTHER_EXAMPLES: readonly string[] = ofOthers.map(
    ({ code }) => code,
);

/** Every code block in the guide's chapters. */
export const GUIDE_EXAMPLES: readonly string[] = ofGuide.map(
    ({ code }) => code,
);
