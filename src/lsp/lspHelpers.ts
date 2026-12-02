import * as prettier from 'prettier';
import type {
    Range,
    TextEdit,
    WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import type {
    CallLikeExpression,
    Node as RemoteNode,
    SourceFile as RemoteSourceFile,
} from 'typescript-7/ast';
import { isCallExpression } from 'typescript-7/ast/is';
import {
    LineIndex,
    parseShoreline,
    type LoweredResult,
    type ParseResult,
} from '@shoreline/lang';
import {
    SHORELINE_PARSER,
    SHORELINE_PRETTIER_PLUGINS,
} from '@shoreline/prettier-plugin';
import type { PrettierConfig } from '../shared/ipcTypes';
import {
    DEFAULT_PRETTIER_OPTIONS,
    toLspPrettierSettings,
} from '../shared/dsl/prettierOptions';
import type { ShorelineLspSettings } from './protocol';

export const RENAME_AT_POSITION_COMMAND = 'shoreline.renameAtPosition';
export const PLACE_CURSOR_COMMAND = 'shoreline.placeCursor';
export const BATCH_TIMEOUT_MS = 2500;

export interface OpenDocumentState {
    uri: string;
    virtualUri: string;
    version: number;
    virtualVersion: number;
    text: string;
    lines: LineIndex;
    parsed: ParseResult;
    lowered: LoweredResult;
    isDocsExample: boolean;
}

export function withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    fallback: T,
): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    return Promise.race([
        promise.finally(() => {
            if (timer) {
                clearTimeout(timer);
            }
        }),
        new Promise<T>((resolve) => {
            timer = setTimeout(() => resolve(fallback), ms);
        }),
    ]);
}

export function rangeFromOffsets(
    lines: LineIndex,
    start: number,
    end: number,
): Range {
    return {
        end: lines.positionAt(end),
        start: lines.positionAt(start),
    };
}

export function offsetRangeFromLspRange(
    lines: LineIndex,
    range: Range,
): { start: number; end: number } {
    return {
        end: lines.offsetAt(range.end.line, range.end.character),
        start: lines.offsetAt(range.start.line, range.start.character),
    };
}

export function minimalTextEdits(
    lines: LineIndex,
    oldText: string,
    newText: string,
): TextEdit[] {
    if (oldText === newText) {
        return [];
    }
    let prefix = 0;
    const minLen = Math.min(oldText.length, newText.length);
    while (prefix < minLen && oldText[prefix] === newText[prefix]) {
        prefix++;
    }
    let oldEnd = oldText.length;
    let newEnd = newText.length;
    while (
        oldEnd > prefix &&
        newEnd > prefix &&
        oldText[oldEnd - 1] === newText[newEnd - 1]
    ) {
        oldEnd--;
        newEnd--;
    }
    return [
        {
            newText: newText.slice(prefix, newEnd),
            range: rangeFromOffsets(lines, prefix, oldEnd),
        },
    ];
}

export function versionedWorkspaceEdit(
    doc: OpenDocumentState,
    edits: TextEdit[],
): WorkspaceEdit {
    return {
        documentChanges: [
            {
                edits,
                textDocument: {
                    uri: doc.uri,
                    version: doc.version,
                },
            },
        ],
    };
}

export async function formatShorelineText(
    text: string,
    settings: ShorelineLspSettings,
): Promise<string> {
    const { shorelineQuoteStyle, shorelineWetSameLine, ...rest } = settings;
    const quotes = shorelineQuoteStyle ?? DEFAULT_PRETTIER_OPTIONS.quotes;
    return prettier.format(text, {
        printWidth: DEFAULT_PRETTIER_OPTIONS.printWidth,
        semi: DEFAULT_PRETTIER_OPTIONS.semi,
        singleQuote: quotes !== 'double',
        tabWidth: DEFAULT_PRETTIER_OPTIONS.tabWidth,
        trailingComma: DEFAULT_PRETTIER_OPTIONS.trailingComma,
        ...rest,
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PRETTIER_PLUGINS,
        quotes,
        wetOnSameLine:
            shorelineWetSameLine ?? DEFAULT_PRETTIER_OPTIONS.wetOnSameLine,
    });
}

/** Format Shoreline DSL source using the editor's Prettier options (Node-only). */
export async function formatDsl(
    code: string,
    userConfig: PrettierConfig = {},
): Promise<string> {
    return (
        await formatShorelineText(code, toLspPrettierSettings(userConfig))
    ).trimEnd();
}

export function isValidShoreline(source: string): boolean {
    const parsed = parseShoreline(source, { recover: true });
    return !parsed.recovered && parsed.diagnostics.length === 0;
}

export function findRemoteNodeBySpan(
    sourceFile: RemoteSourceFile,
    targetStart: number,
    targetEnd: number,
): RemoteNode | null {
    let best: RemoteNode | null = null;
    const visit = (node: RemoteNode): void => {
        if (node.end < targetStart || node.pos > targetEnd) {
            return;
        }
        if (node.end === targetEnd && node.pos <= targetStart) {
            if (!best || node.end - node.pos <= best.end - best.pos) {
                best = node;
            }
        }
        node.forEachChild(visit);
    };
    visit(sourceFile);
    return best;
}

export function findRemoteCallAtSpan(
    sourceFile: RemoteSourceFile,
    targetStart: number,
    targetEnd: number,
): CallLikeExpression | null {
    let found: CallLikeExpression | null = null;
    const visit = (node: RemoteNode): void => {
        if (node.end < targetStart || node.pos > targetEnd) {
            return;
        }
        if (
            isCallExpression(node) &&
            node.end === targetEnd &&
            node.pos <= targetStart
        ) {
            found = node;
        }
        node.forEachChild(visit);
    };
    visit(sourceFile);
    return found;
}
