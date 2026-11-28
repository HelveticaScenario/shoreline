// Types for the deep monaco-editor ESM files the renderer imports.
// monaco-editor ships types only for its main entry; these cover just the
// members used.

declare module 'monaco-editor/esm/vs/base/common/color.js' {
    export class Color {
        static fromHex(hex: string): Color;
        isTransparent(): boolean;
        /** The color as CSS: hex, or rgba() when it has alpha. */
        toString(): string;
    }
}

declare module 'monaco-editor/esm/vs/editor/common/encodedTokenAttributes.js' {
    /** Decodes the metadata a token theme matches a token type to. */
    export const TokenMetadata: {
        getFontStyle(metadata: number): number;
        getForeground(metadata: number): number;
    };
}

declare module 'monaco-editor/esm/vs/editor/common/languages/supports/tokenization.js' {
    import type { Color } from 'monaco-editor/esm/vs/base/common/color.js';

    export interface ITokenThemeRule {
        token: string;
        foreground?: string;
        background?: string;
        fontStyle?: string;
    }

    export class TokenTheme {
        static createFromRawTokenTheme(
            source: ITokenThemeRule[],
            customTokenColors: string[],
        ): TokenTheme;
        /** Index 0 is unused. */
        getColorMap(): (Color | undefined)[];
        /** The encoded metadata of `token`; see TokenMetadata. */
        match(languageId: number, token: string): number;
    }
}

declare module 'monaco-editor/esm/vs/editor/standalone/common/themes.js' {
    import type { ITokenThemeRule } from 'monaco-editor/esm/vs/editor/common/languages/supports/tokenization.js';

    interface BuiltinTheme {
        rules: ITokenThemeRule[];
        encodedTokensColors?: string[];
    }
    export const vs: BuiltinTheme;
    export const vs_dark: BuiltinTheme;
}

declare module 'monaco-editor/esm/vs/editor/common/core/editorColorRegistry.js' {
    /** Ids of the editor's bracket pair colorization colors. */
    export const editorBracketHighlightingForeground1: string;
    export const editorBracketHighlightingForeground2: string;
    export const editorBracketHighlightingForeground3: string;
    export const editorBracketHighlightingForeground4: string;
    export const editorBracketHighlightingForeground5: string;
    export const editorBracketHighlightingForeground6: string;
    export const editorBracketHighlightingUnexpectedBracketForeground: string;
}

declare module 'monaco-editor/esm/vs/platform/theme/common/colorUtils.js' {
    export const Extensions: { ColorContribution: string };
}

declare module 'monaco-editor/esm/vs/platform/registry/common/platform.js' {
    import type { Color } from 'monaco-editor/esm/vs/base/common/color.js';

    /** The theme surface the color registry resolves defaults against. */
    export interface ColorTheme {
        type: 'dark' | 'light';
        getColor(id: string): Color | undefined;
    }

    export const Registry: {
        as(id: string): {
            resolveDefaultColor(
                id: string,
                theme: ColorTheme,
            ): Color | undefined;
        };
    };
}

// The bundled TypeScript language adapters, which the JSDoc link providers
// extend to render their documentation.
declare module 'monaco-editor/esm/vs/language/typescript/languageFeatures.js' {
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

declare module 'monaco-editor/esm/vs/platform/commands/common/commands.service.js' {
    export interface ICommandService {
        executeCommand(id: string, ...args: unknown[]): Promise<unknown>;
    }
    /** Service identifier; pass to a command handler's `accessor.get`. */
    export const ICommandService: { readonly __brand: 'ICommandService' };
}

declare module 'monaco-editor/esm/vs/common/initialize.js' {
    export function initialize(
        create: (ctx: unknown, createData: unknown) => object,
    ): void;
}

declare module 'monaco-editor/esm/vs/language/typescript/tsWorker.js' {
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

declare module 'monaco-editor/esm/vs/language/typescript/lib/typescriptServices.js' {
    /** The whole compiler API of the TypeScript Monaco bundles. */
    export const typescript: typeof import('typescript');
}
