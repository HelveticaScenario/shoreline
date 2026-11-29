// Types for the files of the TypeScript language features package the
// renderer imports, which the package does not export; these cover just the
// members used.

// The bundled TypeScript language adapters, which the JSDoc link providers
// extend to render their documentation.
declare module '@codingame/monaco-vscode-standalone-typescript-language-features/languages/features/typescript/languageFeatures.js' {
    import type {
        IPosition,
        IRange,
        Uri,
        editor,
        languages,
        typescript,
    } from 'monaco-editor';
    import type { TextSpan } from 'typescript';

    type WorkerAccessor = (
        ...uris: Uri[]
    ) => Promise<typescript.TypeScriptWorker>;

    export class Adapter {
        constructor(worker: WorkerAccessor);
        protected _worker: WorkerAccessor;
        protected _textSpanToRange(
            model: editor.ITextModel,
            span: TextSpan,
        ): IRange;
    }

    export class QuickInfoAdapter
        extends Adapter
        implements languages.HoverProvider
    {
        provideHover(
            model: editor.ITextModel,
            position: IPosition,
        ): Promise<languages.Hover | undefined>;
    }

    export class SuggestAdapter
        extends Adapter
        implements languages.CompletionItemProvider
    {
        static convertKind(kind: string): languages.CompletionItemKind;
        get triggerCharacters(): string[];
        provideCompletionItems(
            model: editor.ITextModel,
            position: IPosition,
        ): Promise<languages.CompletionList | undefined>;
        resolveCompletionItem(
            item: languages.CompletionItem,
        ): Promise<languages.CompletionItem>;
    }

    export class SignatureHelpAdapter
        extends Adapter
        implements languages.SignatureHelpProvider
    {
        static _toSignatureHelpTriggerReason(
            context: languages.SignatureHelpContext,
        ): unknown;
        signatureHelpTriggerCharacters: string[];
        provideSignatureHelp(
            model: editor.ITextModel,
            position: IPosition,
            token: unknown,
            context: languages.SignatureHelpContext,
        ): Promise<languages.SignatureHelpResult | undefined>;
    }
}

declare module '@codingame/monaco-vscode-standalone-typescript-language-features/internal/common/initialize.js' {
    export function initialize(
        create: (ctx: unknown, createData: unknown) => object,
    ): void;
}

declare module '@codingame/monaco-vscode-standalone-typescript-language-features/languages/features/typescript/tsWorker.js' {
    export class TypeScriptWorker {
        constructor(ctx: unknown, createData: unknown);
        getLanguageService(): import('typescript').LanguageService;
        getScriptKind(fileName: string): import('typescript').ScriptKind;
        getSyntacticDiagnostics(
            fileName: string,
        ): Promise<import('typescript').Diagnostic[]>;
        getSemanticDiagnostics(
            fileName: string,
        ): Promise<import('typescript').Diagnostic[]>;
        getSuggestionDiagnostics(
            fileName: string,
        ): Promise<import('typescript').Diagnostic[]>;
        getDefinitionAtPosition(
            fileName: string,
            position: number,
        ): Promise<readonly import('typescript').DefinitionInfo[] | undefined>;
        getReferencesAtPosition(
            fileName: string,
            position: number,
        ): Promise<import('typescript').ReferenceEntry[] | undefined>;
        getDocumentHighlights(
            fileName: string,
            position: number,
            filesToSearch: string[],
        ): Promise<import('typescript').DocumentHighlights[] | undefined>;
        findRenameLocations(
            fileName: string,
            position: number,
            findInStrings: boolean,
            findInComments: boolean,
            providePrefixAndSuffixTextForRename: boolean,
        ): Promise<readonly import('typescript').RenameLocation[] | undefined>;
        provideInlayHints(
            fileName: string,
            start: number,
            end: number,
        ): Promise<readonly import('typescript').InlayHint[]>;
        getQuickInfoAtPosition(
            fileName: string,
            position: number,
        ): Promise<import('typescript').QuickInfo | undefined>;
        getCompletionsAtPosition(
            fileName: string,
            position: number,
        ): Promise<import('typescript').CompletionInfo | undefined>;
        getRenameInfo(
            fileName: string,
            position: number,
            options: import('typescript').RenameInfoOptions,
        ): Promise<import('typescript').RenameInfo>;
        getNavigationTree(
            fileName: string,
        ): Promise<import('typescript').NavigationTree | undefined>;
        getCodeFixesAtPosition(
            fileName: string,
            start: number,
            end: number,
            errorCodes: number[],
            formatOptions: import('typescript').FormatCodeSettings,
        ): Promise<readonly import('typescript').CodeFixAction[]>;
        getFormattingEditsForDocument(
            fileName: string,
            options: import('typescript').FormatCodeSettings,
        ): Promise<import('typescript').TextChange[]>;
        getFormattingEditsForRange(
            fileName: string,
            start: number,
            end: number,
            options: import('typescript').FormatCodeSettings,
        ): Promise<import('typescript').TextChange[]>;
        getFormattingEditsAfterKeystroke(
            fileName: string,
            position: number,
            ch: string,
            options: import('typescript').FormatCodeSettings,
        ): Promise<import('typescript').TextChange[]>;
        /** The mirror model named `fileName`, or null for a lib. */
        protected _getModel(
            fileName: string,
        ): { getValue(): string; version: number } | null;
        /** The text the language service reads for `fileName`. */
        protected _getScriptText(fileName: string): string | undefined;
        /** `diagnostics` without their source files, to cross to the main thread. */
        static clearFiles(
            diagnostics: readonly import('typescript').Diagnostic[],
        ): import('typescript').Diagnostic[];
    }
}

declare module '@codingame/monaco-vscode-standalone-typescript-language-features/languages/features/typescript/lib/typescriptServices.js' {
    /** The whole compiler API of the TypeScript Monaco bundles. */
    export const typescript: typeof import('typescript');
}
