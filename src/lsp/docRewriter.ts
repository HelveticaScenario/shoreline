import type { ModuleSchema } from '@modular/core';
import { isGeneratedName, LineIndex } from '@shoreline/lang';
import type { QuoteStyle } from '@shoreline/prettier-plugin';
import { requoteMarkdown } from '../lang/requote';
import {
    lookupDocsTargetAtPosition,
    lookupDocsTargetByName,
    type DocsIndex,
} from '../shared/dsl/docsIndex';
import { OPEN_DOCS_COMMAND, type DocsTarget } from '../shared/languageTooling';

/**
 * The end of a `{@link}` to a declaration, from after its text. tsc writes one
 * as a link to the declaration's place.
 */
const FILE_LINK_END_RE = /\]\((file:[^)#\s]+)#(\d+),(\d+)-\d+,\d+\)/g;
/**
 * A name the library declares for an internal module, which starts with `_`.
 * An output starts with `_` too, but the library declares it as a member.
 */
const INTERNAL_DECLARATION_RE =
    /\b(?:class|const|enum|function|interface|namespace|type)\s+(_\w+)/g;
/** How tsc opens an example written without a fence of its own. */
const TSC_EXAMPLE_FENCE_RE = /^```tsx$/gm;

function openDocsUri(target: DocsTarget): string {
    return `command:${OPEN_DOCS_COMMAND}?${encodeURIComponent(JSON.stringify([target]))}`;
}

/**
 * Where the `[` is of a link whose text ends where `markdown` does: the one
 * that pairs with its `]`, or the last when the text has a `]` of its own.
 */
function linkStart(markdown: string): number {
    const paragraph = markdown.lastIndexOf('\n\n') + 1;
    let depth = 1;
    for (let i = markdown.length - 1; i >= paragraph; i--) {
        if (markdown[i - 1] !== '\\' && '[]'.includes(markdown[i])) {
            depth += markdown[i] === ']' ? 1 : -1;
            if (depth === 0) {
                return i;
            }
        }
    }
    return markdown.lastIndexOf('[');
}

/** The text of a link with its brackets escaped, outside of code. */
function escapeBrackets(text: string): string {
    return text
        .split(/(`[^`]*`)/)
        .map((part, i) => (i % 2 ? part : part.replace(/[[\]]/g, '\\$&')))
        .join('');
}

export class DocRewriter {
    private libLines: LineIndex | null = null;
    private libLinesV2: LineIndex | null = null;
    private hasDistinctLibV2 = false;
    private docsIndex: DocsIndex | null = null;
    private experimentalNames = new Set<string>();
    private internalNames: ReadonlySet<string> = new Set();

    update(params: {
        libSource?: string;
        libSourceV2?: string;
        docsIndex?: DocsIndex;
        schemas?: readonly ModuleSchema[];
    }): void {
        if (params.libSource !== undefined) {
            this.libLines = new LineIndex(params.libSource);
        }
        if (params.libSourceV2 !== undefined) {
            this.libLinesV2 = new LineIndex(params.libSourceV2);
            this.hasDistinctLibV2 = true;
        } else if (params.libSource !== undefined) {
            this.libLinesV2 = this.libLines;
            this.hasDistinctLibV2 = false;
        }
        if (
            params.libSource !== undefined ||
            params.libSourceV2 !== undefined
        ) {
            const sources = [
                this.libLines?.text ?? '',
                this.hasDistinctLibV2 ? (this.libLinesV2?.text ?? '') : '',
            ];
            this.internalNames = new Set(
                sources.flatMap((src) => [
                    ...(src.match(/\b__\w+/g) ?? []),
                    ...Array.from(
                        src.matchAll(INTERNAL_DECLARATION_RE),
                        ([, name]) => name,
                    ),
                ]),
            );
        }
        if (params.docsIndex !== undefined) {
            this.docsIndex = params.docsIndex;
        }
        if (params.schemas !== undefined) {
            this.experimentalNames = new Set(
                params.schemas
                    .filter((s) => s.experimental)
                    .flatMap((s) => {
                        const leaf = s.name.split('.').pop() ?? s.name;
                        const withoutDollar = leaf.startsWith('$')
                            ? leaf.slice(1)
                            : leaf;
                        return [s.name, leaf, withoutDollar];
                    }),
            );
        }
    }

    isInternalName(name: string): boolean {
        return isGeneratedName(name) || this.internalNames.has(name);
    }

    isExperimentalLabel(label: string): boolean {
        return this.experimentalNames.has(label);
    }

    /**
     * tsc's documentation as the editor shows it: a `{@link}` to a name the DSL
     * declares opens its Docs page, one to any other name is plain text, and
     * code examples are quoted the user's way.
     */
    rewriteMarkdown(
        markdown: string,
        libUri: string,
        quoteStyle: QuoteStyle,
        libUriV2?: string,
    ): string {
        let linked = '';
        let end = 0;
        for (const match of markdown.matchAll(FILE_LINK_END_RE)) {
            const [whole, uri, line, column] = match;
            const before = linked + markdown.slice(end, match.index);
            const start = linkStart(before);
            const text = before.slice(start + 1);
            const isLib = uri === libUri || (libUriV2 && uri === libUriV2);
            linked =
                before.slice(0, Math.max(start, 0)) +
                (isLib
                    ? this.docsLink(
                          text,
                          Number(line) - 1,
                          Number(column) - 1,
                          uri === libUriV2,
                      )
                    : escapeBrackets(text));
            end = match.index + whole.length;
        }
        linked += markdown.slice(end);
        return requoteMarkdown(
            linked.replace(TSC_EXAMPLE_FENCE_RE, '```js'),
            quoteStyle,
        );
    }

    private docsLink(
        text: string,
        line: number,
        character: number,
        v2 = false,
    ): string {
        const target =
            (v2
                ? this.lookupDocsAtLibV2Position(line, character)
                : this.lookupDocsAtLibPosition(line, character)) ??
            (this.docsIndex && lookupDocsTargetByName(this.docsIndex, text));
        const shown = escapeBrackets(text);
        return target ? `[${shown}](${openDocsUri(target)})` : shown;
    }

    lookupDocsAtLibPosition(
        line: number,
        character: number,
    ): DocsTarget | null {
        if (!this.docsIndex || !this.libLines) {
            return null;
        }
        return lookupDocsTargetAtPosition(
            this.docsIndex,
            this.libLines,
            line,
            character,
        );
    }

    lookupDocsAtLibV2Position(
        line: number,
        character: number,
    ): DocsTarget | null {
        if (!this.docsIndex || !this.libLinesV2) {
            return null;
        }
        if (!this.hasDistinctLibV2) {
            return this.lookupDocsAtLibPosition(line, character);
        }
        if (this.docsIndex.entriesV2) {
            return lookupDocsTargetAtPosition(
                this.docsIndex,
                this.libLinesV2,
                line,
                character,
                true,
            );
        }
        const offset = this.libLinesV2.offsetAt(line, character);
        const word = /^[\w$]+/.exec(this.libLinesV2.text.slice(offset))?.[0];
        return word ? lookupDocsTargetByName(this.docsIndex, word) : null;
    }
}
