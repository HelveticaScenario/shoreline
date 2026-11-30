import type { IDisposable } from 'monaco-editor';
import type { ModuleSchema } from '@modular/core';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { QuoteStyle } from '../../../shared/ipcTypes';
import { createDslLibModel } from './monacoHelpers';
import { registerDollarQuoteQuickFix } from './dollarQuoteQuickFix';
import { registerOutputResolutionHints } from './outputResolutionHints';
import { startLanguageClient } from './languageServer/languageClient';
import { PATCH_LANGUAGE } from './patchLanguage';

export interface PatchLanguageOptions {
    /** Module schemas for building symbol sets */
    schemas: readonly ModuleSchema[];
    /** The quote style code examples in hovers and completions follow. */
    quotes: () => QuoteStyle;
}

/**
 * Bracket and quote pairs matching VS Code's JavaScript language configuration.
 * Monaco's bundled configuration declares no `surroundingPairs`, so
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
function configurePatchPairs(monaco: Monaco) {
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
 * The patch language: its pairs, the DSL lib, the language server's answers
 * and the editor's own hints and fixes.
 */
export function setupPatchLanguage(
    monaco: Monaco,
    libSource: string,
    { schemas, quotes }: PatchLanguageOptions,
): IDisposable {
    const libModel = createDslLibModel(monaco, libSource);
    const disposables = [
        configurePatchPairs(monaco),
        libModel,
        startLanguageClient({
            libModelUri: libModel.uri,
            monaco,
            quotes,
            schemas,
        }),
        registerOutputResolutionHints(monaco),
        registerDollarQuoteQuickFix(monaco),
    ];
    return {
        dispose() {
            for (const disposable of disposables.reverse()) {
                disposable.dispose();
            }
        },
    };
}
