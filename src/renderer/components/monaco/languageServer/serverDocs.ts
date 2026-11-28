/**
 * The language server's docs as the editor shows them: a link into the DSL
 * lib opens the Docs panel or a peek at the declaration, code examples
 * follow the quote style, and experimental modules say so in the completion
 * list. The server writes a `{@link}` as a Markdown link to the lib, at
 * `#line,column-line,column`, one-based.
 */
import type { ModuleSchema } from '@modular/core';
import type { IPosition, Uri, editor } from 'monaco-editor';
import ts from 'typescript';
import * as vscode from 'vscode';
import type { QuoteStyle } from '../../../../shared/ipcTypes';
import { requoteMarkdown } from '../../../dsl/requote';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { libDeclarationName } from '../declarationName';
import type { DocsNames } from '../definitionDocs';
import {
    LINK_TRUST,
    experimentalLabels,
    linkResolver,
} from '../jsDocLinkProviders';

const LIB_LINK = /\[([^\]]*)\]\(([^)#\s]+)#(\d+),(\d+)-(\d+),(\d+)\)/g;

export interface ServerDocsOptions {
    monaco: Monaco;
    schemas: readonly ModuleSchema[];
    names: DocsNames;
    quotes: () => QuoteStyle;
    libModelUri: Uri;
    /** Whether a URI the server writes names the DSL lib. */
    isServerLib: (uri: string) => boolean;
}

export function serverDocs(options: ServerDocsOptions) {
    const { monaco, names, quotes, libModelUri, isServerLib } = options;
    const experimental = experimentalLabels(options.schemas);

    let parsed: { version: number; file: ts.SourceFile } | null = null;
    /** The lib model and its parse, kept while its text is unchanged. */
    const lib = (): {
        model: editor.ITextModel;
        file: ts.SourceFile;
    } | null => {
        const model = monaco.editor.getModel(libModelUri);
        if (!model) {
            return null;
        }
        if (parsed?.version !== model.getVersionId()) {
            parsed = {
                file: ts.createSourceFile(
                    'dsl-lib.d.ts',
                    model.getValue(),
                    ts.ScriptTarget.Latest,
                    true,
                ),
                version: model.getVersionId(),
            };
        }
        return { file: parsed.file, model };
    };

    /** Where the last completion list was asked, for its items' links. */
    let completedAt: { from: Uri; position: IPosition } | null = null;

    const rewrite = (
        markdown: string,
        at: { from: Uri; position: IPosition } | null,
    ): vscode.MarkdownString => {
        const linked = markdown.replace(
            LIB_LINK,
            (match, text: string, url: string, l1, c1, l2, c2) => {
                const toLib = isServerLib(url);
                const found = toLib ? lib() : null;
                if (!found || !at) {
                    return toLib ? text : match;
                }
                const start = found.model.getOffsetAt({
                    column: Number(c1),
                    lineNumber: Number(l1),
                });
                const end = found.model.getOffsetAt({
                    column: Number(c2),
                    lineNumber: Number(l2),
                });
                const uri = linkResolver(
                    names,
                    at.from,
                    at.position,
                )({
                    name: text.replace(/^`+|`+$/g, ''),
                    target: {
                        fileName: libModelUri.toString(),
                        textSpan: { length: end - start, start },
                    },
                });
                return uri ? `[${text}](${uri})` : text;
            },
        );
        const result = new vscode.MarkdownString(
            requoteMarkdown(linked, quotes()),
        );
        result.isTrusted = LINK_TRUST;
        return result;
    };

    const rewriteDocs = <T extends string | vscode.MarkdownString | undefined>(
        docs: T,
        at: { from: Uri; position: IPosition } | null,
    ) =>
        docs === undefined
            ? docs
            : rewrite(typeof docs === 'string' ? docs : docs.value, at);

    const where = (
        document: vscode.TextDocument,
        position: vscode.Position,
    ) => ({
        from: monaco.Uri.parse(document.uri.toString()),
        position: {
            column: position.character + 1,
            lineNumber: position.line + 1,
        },
    });

    return {
        /** The qualified name of the lib declaration at `offset`. */
        declarationName(offset: number): string | null {
            const found = lib();
            return found ? libDeclarationName(ts, found.file, offset) : null;
        },

        hover(
            hover: vscode.Hover,
            document: vscode.TextDocument,
            position: vscode.Position,
        ): vscode.Hover {
            const at = where(document, position);
            return new vscode.Hover(
                hover.contents.map((content) =>
                    content instanceof vscode.MarkdownString ||
                    typeof content === 'string'
                        ? rewriteDocs(content, at)
                        : content,
                ),
                hover.range,
            );
        },

        completions(
            items: vscode.CompletionItem[],
            document: vscode.TextDocument,
            position: vscode.Position,
        ): vscode.CompletionItem[] {
            completedAt = where(document, position);
            for (const item of items) {
                // A module, not a patch's own name that happens to match.
                if (
                    typeof item.label === 'string' &&
                    experimental.has(item.label) &&
                    (item.kind === vscode.CompletionItemKind.Function ||
                        item.kind === vscode.CompletionItemKind.Method)
                ) {
                    item.label = {
                        description: 'experimental',
                        label: item.label,
                    };
                }
            }
            return items;
        },

        resolved(item: vscode.CompletionItem): vscode.CompletionItem {
            item.documentation = rewriteDocs(item.documentation, completedAt);
            return item;
        },

        signatures(
            help: vscode.SignatureHelp,
            document: vscode.TextDocument,
            position: vscode.Position,
        ): vscode.SignatureHelp {
            const at = where(document, position);
            for (const signature of help.signatures) {
                signature.documentation = rewriteDocs(
                    signature.documentation,
                    at,
                );
                for (const parameter of signature.parameters) {
                    parameter.documentation = rewriteDocs(
                        parameter.documentation,
                        at,
                    );
                }
            }
            return help;
        },
    };
}
