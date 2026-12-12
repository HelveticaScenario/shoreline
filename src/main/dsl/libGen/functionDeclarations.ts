import { EXPERIMENTAL_NOTICE } from '../../../shared/dsl/experimental';
import { GLOBAL_ENTRIES } from '../../../shared/dsl/globalDocs';
import { withMeta } from '../../../shared/dsl/paramRange';
import {
    functionName,
    readDocText,
    renderDocContentJsDoc,
    type FunctionDoc,
} from '../../../shared/dsl/referenceDocs';
import { parseDeclaration } from '@shoreline/lang';
import type { DocsTarget } from '../../../shared/languageTooling';
import { jsDocComment } from '../jsDoc';
import { documented, page, type LibText } from './libText';

/** `TrackTap`'s members, documented as what `$trackTap` returns. */
export function renderTrackTapMembers(): string {
    const trackTap = GLOBAL_ENTRIES.find((e) => e.name === '$trackTap');
    return (trackTap?.returns?.members ?? [])
        .flatMap(({ name, description, meta }) => [
            ...jsDocComment([withMeta(description, meta)], '  '),
            `  readonly ${name.replace(/^\./, '')}: CollectionWithRange;`,
        ])
        .join('\n');
}

/**
 * The JSDoc of `fn` above one `declaration`: its docs
 * (`renderDocContentJsDoc`) after any `lead` lines, then the `@param`s it
 * declares from the `from`th on.
 */
export function functionJsDoc(
    fn: FunctionDoc,
    declaration: string,
    { indent = '', lead = [] as string[], from = 0 } = {},
): string[] {
    const { name, params } = parseDeclaration(declaration);
    const returns =
        fn.returns && withMeta(fn.returns.description, fn.returns.meta);
    return jsDocComment(
        [
            ...(fn.experimental ? [EXPERIMENTAL_NOTICE, ''] : []),
            ...lead,
            ...renderDocContentJsDoc(fn.docs, name),
            ...params
                .slice(from)
                .filter((p) => p.name in fn.params)
                .map((p) => {
                    const { description, meta } = readDocText(
                        fn.params[p.name],
                    );
                    return `@param ${p.name} ${withMeta(description, meta)}`;
                }),
            ...(returns ? [`@returns ${returns}`] : []),
            ...(fn.experimental ? ['@experimental'] : []),
        ],
        indent,
    );
}

/**
 * Every overload of each of `fns`, documented, as a global function on the
 * `symbolType` page of its name.
 */
export function renderFunctions(
    fns: FunctionDoc[],
    symbolType: DocsTarget['symbolType'],
): LibText[] {
    return fns.flatMap((fn) => {
        const name = functionName(fn);
        return fn.declarations.flatMap((declaration) => [
            documented(
                name,
                page(symbolType, name),
                ...functionJsDoc(fn, declaration),
                `function ${declaration};`,
            ),
            '',
        ]);
    });
}
