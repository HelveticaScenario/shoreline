import type { IDisposable } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { startLanguageClient } from './languageServer/languageClient';
import { PATCH_LANGUAGE } from './patchLanguage';

/**
 * Bracket and quote pairs matching VS Code's JavaScript language configuration.
 * Monaco's bundled configuration declares no `surroundingPairs`, so the editor
 * falls back to `autoClosingPairs`, which omits `<`/`>` and therefore replaces
 * a selection rather than wrapping it. Declaring the pairs wraps in `<>` as in
 * `()`, `[]` and `{}`, which mini-notation uses for grouping inside pattern
 * strings.
 *
 * Colorization is left unconfigured: with no `colorizedBracketPairs`, the
 * editor excludes `<`/`>` from bracket-pair colors, so comparison operators
 * keep the operator color. Configuring the field opts them in, which is why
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
        // Include an optional leading `~` so `getWordAtPosition` (completions,
        // hover, rename word ranges) keeps `.sl2` `~groove` names intact.
        // Double-click / word selection uses `wordSeparators` in editorOptions.
        wordPattern:
            /(-?\d*\.\d\w*)|(~?[^`~!@#%^&*()\-=+[{\]}\\|;:'",.<>/?\s]+)/,
    });
}

/**
 * Sets up the patch language: its bracket and quote pairs, and the language
 * client, which gives the editor everything the server answers.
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
