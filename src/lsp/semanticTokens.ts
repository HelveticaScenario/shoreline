import type {
    SemanticTokens,
    SemanticTokensParams,
    ServerCapabilities,
} from 'vscode-languageserver-protocol';
import {
    isValueBindingReference,
    isValueBindingStatement,
    walkAst,
} from '@shoreline/lang';
import type { RequestContext } from './serverServices';

const TOKEN_TYPES = ['variable'] as const;
const TOKEN_MODIFIERS = ['declaration', 'readonly'] as const;

const VARIABLE_TYPE = 0;
const MOD_DECLARATION = 1 << 0;
const MOD_READONLY = 1 << 1;

export const SEMANTIC_TOKENS_CAPABILITIES: ServerCapabilities = {
    semanticTokensProvider: {
        full: true,
        legend: {
            tokenModifiers: [...TOKEN_MODIFIERS],
            tokenTypes: [...TOKEN_TYPES],
        },
    },
};

interface RawToken {
    start: number;
    length: number;
    modifiers: number;
}

/**
 * Semantic tokens for `.sl2` `~name:` value bindings and `~name` references so
 * Monaco colors the `~` and identifier as one constant-variable token rather
 * than a bitwise-NOT operator next to a label or identifier.
 */
export function handleSemanticTokensFull(
    { services }: RequestContext,
    params: SemanticTokensParams,
): Promise<SemanticTokens> {
    const doc = services.docs.get(params.textDocument.uri);
    if (!doc || doc.parsed.dialect !== 'sl2') {
        return Promise.resolve({ data: [] });
    }
    const tokens: RawToken[] = [];
    walkAst(doc.parsed.program, (node) => {
        if (isValueBindingStatement(node)) {
            const { end, start } = node.label;
            if (end > start) {
                tokens.push({
                    length: end - start,
                    modifiers: MOD_DECLARATION | MOD_READONLY,
                    start,
                });
            }
        } else if (isValueBindingReference(node)) {
            const { end, start } = node;
            if (end > start) {
                tokens.push({
                    length: end - start,
                    modifiers: MOD_READONLY,
                    start,
                });
            }
        }
    });
    tokens.sort((a, b) => a.start - b.start);

    const data: number[] = [];
    let prevLine = 0;
    let prevChar = 0;
    for (const { length, modifiers, start } of tokens) {
        const { character, line } = doc.lines.positionAt(start);
        const deltaLine = line - prevLine;
        const deltaStart = deltaLine === 0 ? character - prevChar : character;
        data.push(deltaLine, deltaStart, length, VARIABLE_TYPE, modifiers);
        prevLine = line;
        prevChar = character;
    }
    return Promise.resolve({ data });
}
