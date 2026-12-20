import type { InitializeResult } from 'vscode-languageserver-protocol';
import { FORMAT_STATEMENT_REQUEST } from '../shared/languageTooling';
import { CODE_ACTION_CAPABILITIES, handleCodeAction } from './codeActions';
import {
    COMPLETION_CAPABILITIES,
    handleCompletion,
    handleCompletionResolve,
} from './completions';
import { handleDiagnostic } from './diagnostics';
import { handleFormatStatement, handleFormatting } from './formatting';
import { handleHover, handleSignatureHelp } from './hover';
import { handleInlayHint } from './inlayHints';
import {
    NAVIGATION_CAPABILITIES,
    handleDefinition,
    handleDocumentHighlight,
    handleImplementation,
    handleReferences,
    handleTypeDefinition,
} from './navigation';
import {
    handleDocumentSymbol,
    handleFoldingRange,
    handleSelectionRange,
} from './outline';
import {
    RENAME_CAPABILITIES,
    handlePrepareRename,
    handleRename,
} from './rename';
import type { RequestContext } from './serverServices';

/** A handler of one LSP method, whose params the method fixes. */
type RequestHandler = (ctx: RequestContext, params: any) => Promise<unknown>;

export const REQUEST_HANDLERS: Readonly<Record<string, RequestHandler>> = {
    'completionItem/resolve': handleCompletionResolve,
    [FORMAT_STATEMENT_REQUEST]: handleFormatStatement,
    'textDocument/codeAction': handleCodeAction,
    'textDocument/completion': handleCompletion,
    'textDocument/definition': handleDefinition,
    'textDocument/diagnostic': handleDiagnostic,
    'textDocument/documentHighlight': handleDocumentHighlight,
    'textDocument/documentSymbol': handleDocumentSymbol,
    'textDocument/foldingRange': handleFoldingRange,
    'textDocument/formatting': handleFormatting,
    'textDocument/hover': handleHover,
    'textDocument/implementation': handleImplementation,
    'textDocument/inlayHint': handleInlayHint,
    'textDocument/prepareRename': handlePrepareRename,
    'textDocument/references': handleReferences,
    'textDocument/rename': handleRename,
    'textDocument/selectionRange': handleSelectionRange,
    'textDocument/signatureHelp': handleSignatureHelp,
    'textDocument/typeDefinition': handleTypeDefinition,
};

/** Methods that read only a patch's text, never the code tsc checks. */
export const TEXT_METHODS: ReadonlySet<string> = new Set([
    FORMAT_STATEMENT_REQUEST,
    'textDocument/documentSymbol',
    'textDocument/foldingRange',
    'textDocument/formatting',
    'textDocument/selectionRange',
]);

export const INITIALIZE_RESULT: InitializeResult = {
    capabilities: {
        ...CODE_ACTION_CAPABILITIES,
        ...COMPLETION_CAPABILITIES,
        ...NAVIGATION_CAPABILITIES,
        ...RENAME_CAPABILITIES,
        diagnosticProvider: {
            interFileDependencies: false,
            workspaceDiagnostics: false,
        },
        documentFormattingProvider: true,
        inlayHintProvider: true,
        positionEncoding: 'utf-16',
        textDocumentSync: { change: 2, openClose: true },
    },
    serverInfo: { name: 'shoreline-lsp', version: '1.0.0' },
};
