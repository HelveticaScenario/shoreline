import type { editor, IDisposable } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { applyDslLibToMonaco } from './monacoHelpers';
import { EDITOR_COMPILER_OPTIONS } from '../../../shared/dsl/compilerOptions';
import { registerDollarQuoteQuickFix } from './dollarQuoteQuickFix';
import { registerJsDocLinkProviders } from './jsDocLinkProviders';
import {
    docsNames,
    registerDefinitionDocs,
    workerDefinitionSource,
} from './definitionDocs';
import { registerRenameProvider } from './renameProvider';
import { registerOutputResolutionHints } from './outputResolutionHints';
import type { ModuleSchema } from '@modular/core';
import type { LanguageServerInfo, QuoteStyle } from '../../../shared/ipcTypes';
import { startLanguageClient } from './languageServer/languageClient';
import { PATCH_LANGUAGE } from './patchLanguage';

export interface MonacoSetupOptions {
    /** Module schemas for building symbol sets */
    schemas?: ModuleSchema[];
    /** The quote style code examples in hovers and completions follow. */
    quotes: () => QuoteStyle;
    /**
     * Set when the TypeScript language server answers for patches. Monaco's
     * worker then serves only the output hints and the extract and inline
     * refactors.
     */
    languageServer: LanguageServerInfo | null;
}

/**
 * Bracket and quote pairs matching VS Code's JavaScript language configuration.
 * Monaco's bundled JavaScript configuration declares no `surroundingPairs`, so
 * the editor falls back to `autoClosingPairs` — which omits `<`/`>` and
 * therefore replaces a selection rather than wrapping it. Declaring the pairs
 * restores wrapping for `<>` alongside `()`, `[]`, and `{}`, which
 * mini-notation uses for grouping inside pattern strings.
 *
 * Colorization is left unconfigured: with no `colorizedBracketPairs`, the
 * editor excludes `<`/`>` from bracket-pair colors, so comparison operators
 * keep the operator color. Configuring the field opts them in — which is why
 * VS Code colorizes angle brackets in TypeScript but not in JavaScript.
 */
function configureJavascriptPairs(monaco: Monaco) {
    return monaco.languages.setLanguageConfiguration(PATCH_LANGUAGE, {
        autoCloseBefore: ';:.,=}])>` \n\t',
        autoClosingPairs: [
            { close: '}', open: '${' },
            { close: '}', open: '{' },
            { close: ']', open: '[' },
            { close: ')', open: '(' },
            { close: "'", notIn: ['string', 'comment'], open: "'" },
            { close: '"', notIn: ['string'], open: '"' },
            { close: '`', notIn: ['string', 'comment'], open: '`' },
            { close: ' */', notIn: ['string'], open: '/**' },
        ],
        // Typing `$` then `{` around a selection produces `${selection}`; the
        // `${` entry never matches on its own, since surrounding keys off a
        // single typed character.
        surroundingPairs: [
            { close: '}', open: '${' },
            { close: '', open: '$' },
            { close: '}', open: '{' },
            { close: ']', open: '[' },
            { close: ')', open: '(' },
            { close: "'", open: "'" },
            { close: '"', open: '"' },
            { close: '`', open: '`' },
            { close: '>', open: '<' },
        ],
    });
}

/**
 * Hover, completion, signature help, rename and the definitions that open
 * docs, all read from Monaco's worker.
 */
function workerLanguageFeatures(
    monaco: Monaco,
    options: MonacoSetupOptions,
): IDisposable {
    const names = docsNames(options.schemas ?? []);
    const jsDocLinks = registerJsDocLinkProviders(
        monaco,
        options.schemas ?? [],
        names,
        options.quotes,
    );
    const definitionDocs = registerDefinitionDocs(
        monaco,
        names,
        workerDefinitionSource(monaco),
    );
    const rename = registerRenameProvider(monaco);
    return {
        dispose() {
            rename.dispose();
            definitionDocs.dispose();
            jsDocLinks.dispose();
        },
    };
}

/**
 * Every language feature the server answers. The worker's own are off from
 * the start (see startMonaco), so it never runs.
 */
function serverLanguageFeatures(
    monaco: Monaco,
    options: MonacoSetupOptions,
    libModel: editor.ITextModel | undefined,
): IDisposable {
    return startLanguageClient({
        libModelUri:
            libModel?.uri ?? monaco.Uri.parse('file:///modular/dsl-lib.d.ts'),
        monaco,
        quotes: options.quotes,
        schemas: options.schemas ?? [],
    });
}

export function setupMonacoJavascript(
    monaco: Monaco,
    libSource: string,
    options: MonacoSetupOptions,
) {
    const ts = monaco.typescript;
    console.log('Monaco TS version:', ts);
    const jsDefaults = ts.typescriptDefaults;

    jsDefaults.setCompilerOptions(EDITOR_COMPILER_OPTIONS);

    jsDefaults.setDiagnosticsOptions({
        noSemanticValidation: false,
        noSyntaxValidation: false,
    });

    jsDefaults.setEagerModelSync(true);

    const languageConfiguration = configureJavascriptPairs(monaco);
    const { extraLib, extraLibModel } = applyDslLibToMonaco(monaco, libSource);
    const language = options.languageServer
        ? serverLanguageFeatures(monaco, options, extraLibModel)
        : workerLanguageFeatures(monaco, options);
    const outputHints = registerOutputResolutionHints(monaco);
    const dollarQuoteFix = registerDollarQuoteQuickFix(monaco);

    return () => {
        dollarQuoteFix.dispose();
        outputHints.dispose();
        language.dispose();
        languageConfiguration.dispose();
        extraLib?.dispose();
        extraLibModel?.dispose();
    };
}
