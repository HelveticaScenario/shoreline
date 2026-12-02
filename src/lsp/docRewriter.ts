import type { ModuleSchema } from '@modular/core';
import { SyntaxKind } from 'typescript-7/ast';
import { createScanner } from 'typescript-7/ast/scanner';
import { LineIndex, SL_TAP_TYPE, SL_TRACK_FN } from '@shoreline/lang';
import type { QuoteStyle } from '@shoreline/prettier-plugin';
import {
    lookupDocsTargetAtPosition,
    lookupDocsTargetByName,
    type DocsIndex,
    type DocsTarget,
} from '../shared/dsl/docsIndex';

export const OPEN_DOCS_COMMAND = 'shoreline.openDocs';

const LIB_LINK_RE = /\[([^\]]*)\]\(([^)#\s]+)#(\d+),(\d+)-(\d+),(\d+)\)/g;
const CODE_FENCE_RE =
    /(```(?:js|javascript|ts|typescript|shoreline)\n)([\s\S]*?)(```)/g;

/** Requotes string/template literals inside a JS/TS snippet using TypeScript 7's scanner. */
export function requoteSnippet(code: string, quoteStyle: QuoteStyle): string {
    const scanner = createScanner(true, undefined, code);
    let out = '';
    let last = 0;

    for (;;) {
        const kind = scanner.scan();
        if (kind === SyntaxKind.EndOfFile) {
            break;
        }
        const start = scanner.getTokenStart();
        const end = scanner.getTokenEnd();
        const raw = code.slice(start, end);

        if (kind === SyntaxKind.StringLiteral) {
            const body = raw.slice(1, -1);
            if (quoteStyle === 'backtick') {
                // Avoid rewriting object keys or legacy octals
                const prev = code.slice(0, start).trimEnd();
                const next = code.slice(end).trimStart();
                const isKey = next.startsWith(':') && !next.startsWith(':=');
                const isImport = /\bfrom$/.test(prev);
                if (!isKey && !isImport && !/\\[1-9]|\\0\d/.test(body)) {
                    const escaped = body
                        .replace(/\\(['"])/g, '$1')
                        .replace(/`/g, '\\`')
                        .replace(/\$\{/g, '\\${');
                    out += code.slice(last, start) + `\`${escaped}\``;
                    last = end;
                }
            } else {
                const targetQuote = quoteStyle === 'single' ? "'" : '"';
                if (raw[0] !== targetQuote && !raw.includes(targetQuote)) {
                    const unescaped = body.replace(
                        new RegExp(`\\\\${raw[0]}`, 'g'),
                        raw[0],
                    );
                    out +=
                        code.slice(last, start) +
                        `${targetQuote}${unescaped}${targetQuote}`;
                    last = end;
                }
            }
        } else if (
            kind === SyntaxKind.NoSubstitutionTemplateLiteral &&
            quoteStyle !== 'backtick'
        ) {
            const prev = code.slice(0, start);
            const isTagged = /[$\w)\]]$/.test(prev);
            const body = raw.slice(1, -1);
            if (!isTagged && !/[\n\r]/.test(body)) {
                const targetQuote = quoteStyle === 'single' ? "'" : '"';
                if (!body.includes(targetQuote)) {
                    const cleaned = body.replace(/\\([`$])/g, '$1');
                    out +=
                        code.slice(last, start) +
                        `${targetQuote}${cleaned}${targetQuote}`;
                    last = end;
                }
            }
        }
    }

    return out + code.slice(last);
}

/** Requotes fenced code blocks inside Markdown documentation. */
export function requoteMarkdown(
    markdown: string,
    quoteStyle: QuoteStyle,
): string {
    return markdown.replace(
        CODE_FENCE_RE,
        (_match, open: string, body: string, close: string) =>
            `${open}${requoteSnippet(body, quoteStyle)}${close}`,
    );
}

function openDocsUri(target: DocsTarget): string {
    return `command:${OPEN_DOCS_COMMAND}?${encodeURIComponent(JSON.stringify([target]))}`;
}

export class DocRewriter {
    private libLines: LineIndex | null = null;
    private docsIndex: DocsIndex | null = null;
    private experimentalNames = new Set<string>();
    private internalNames = new Set<string>([
        SL_TRACK_FN,
        SL_TAP_TYPE,
        '__SlTrackOptions',
    ]);

    update(params: {
        libSource?: string;
        docsIndex?: DocsIndex;
        schemas?: readonly ModuleSchema[];
    }): void {
        if (params.libSource !== undefined) {
            this.libLines = new LineIndex(params.libSource);
            this.internalNames = new Set([
                SL_TRACK_FN,
                SL_TAP_TYPE,
                '__SlTrackOptions',
                ...(params.libSource.match(/\b__\w+/g) ?? []),
            ]);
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
        return (
            name.startsWith('__sl_') ||
            name.startsWith('__Sl') ||
            this.internalNames.has(name)
        );
    }

    isExperimentalLabel(label: string): boolean {
        return this.experimentalNames.has(label);
    }

    /** Rewrites `{@link}` links to `shoreline.d.ts`, hides `__SlTap`, and applies quote style. */
    rewriteMarkdown(
        markdown: string,
        libUri: string,
        quoteStyle: QuoteStyle,
    ): string {
        const normalizedLib = libUri.toLowerCase();
        let text = markdown.replace(
            LIB_LINK_RE,
            (match, linkText: string, url: string, l1: string, c1: string) => {
                const isLib =
                    url.toLowerCase() === normalizedLib ||
                    url.toLowerCase().endsWith('/shoreline.d.ts');
                if (!isLib) {
                    return match;
                }
                let target: DocsTarget | null = null;
                if (this.docsIndex && this.libLines) {
                    target =
                        lookupDocsTargetAtPosition(
                            this.docsIndex,
                            this.libLines,
                            Math.max(0, Number(l1) - 1),
                            Math.max(0, Number(c1) - 1),
                        ) ?? lookupDocsTargetByName(this.docsIndex, linkText);
                }
                return target
                    ? `[${linkText}](${openDocsUri(target)})`
                    : linkText;
            },
        );

        // Hide internal `__SlTap<typeof __sl_tN>` noise in hover type displays
        text = text.replace(/:\s*__SlTap<typeof\s+__sl_t\d+>/g, ': TrackTap');

        return requoteMarkdown(text, quoteStyle);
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
}
