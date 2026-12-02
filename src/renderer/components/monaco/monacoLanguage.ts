import type { IDisposable } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { startLanguageClient } from './languageServer/languageClient';
import { PATCH_LANGUAGE } from './patchLanguage';

/**
 * Bracket and quote pairs matching VS Code's JavaScript language configuration,
 * plus `<`/`>` surrounding pairs for mini-notation pattern grouping.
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
 * Sets up the patch language: bracket/quote pairs and the `shoreline-lsp`
 * client speaking standard LSP 3.17 over an Electron MessagePort.
 */
export function setupPatchLanguage(monaco: Monaco): IDisposable {
    const disposables = [
        configurePatchPairs(monaco),
        startLanguageClient(monaco),
    ];
    return {
        dispose() {
            for (const disposable of disposables.reverse()) {
                disposable.dispose();
            }
        },
    };
}
