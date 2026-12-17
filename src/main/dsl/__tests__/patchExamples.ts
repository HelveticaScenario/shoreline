import schemas from '@modular/core/schemas.json';
import {
    DOC_EXAMPLES,
    fencedExamples,
} from '../../../lang/__tests__/docExamples';
import type { DocExample } from '../../../shared/dsl/referenceDocs';
import { buildDeclarations } from '../typescriptLibGen';

/** The text of each JSDoc comment in `source`, without its ` * ` gutter. */
function jsDocTexts(source: string): string[] {
    return [...source.matchAll(/\/\*\*([\s\S]*?)\*\//g)].map(([, text]) =>
        text
            .split('\n')
            .map((line) => line.replace(/^[ \t]*\*?[ \t]?/, ''))
            .join('\n'),
    );
}

/** The `@example` tags in a JSDoc comment, each up to its next tag. */
function taggedExamples(text: string): string[] {
    return text
        .replace(/```[\s\S]*?```/g, '')
        .split(/^[ \t]*@(?=\w)/m)
        .flatMap(
            (tag) => /^example\b\s*([\s\S]+)$/.exec(tag)?.[1].trimEnd() ?? [],
        );
}

/** The first line of `code` that is not a comment. */
function firstLine(code: string): string {
    return (
        code.split('\n').find((line) => !/^\s*(?:\/\/.*)?$/.test(line)) ?? code
    );
}

const documented = new Set(DOC_EXAMPLES.map(({ code }) => code));

/** The examples in the DSL's declarations that the docs do not show. */
const declared: DocExample[] = jsDocTexts(
    buildDeclarations(schemas).libSourceV2,
)
    .flatMap((text) => [...fencedExamples(text), ...taggedExamples(text)])
    .filter((code) => !documented.has(code.replace(/^\/\/.*\n/, '')))
    .map((code) => ({ code, title: `declarations: ${firstLine(code)}` }));

/** Every patch a user can read in the app's docs, guide, hovers and
 *  completions, once each. An example of a type alone is not a patch. */
export const PATCH_EXAMPLES: readonly DocExample[] = [
    ...new Map(
        [...declared, ...DOC_EXAMPLES]
            .filter(
                ({ code }) => !/^\s*(?:type|interface|declare)\b/.test(code),
            )
            .map((example) => [example.code, example]),
    ).values(),
];
