import type { IDisposable } from 'monaco-editor';
import type { Monaco } from '../hooks/useCustomMonaco';

/**
 * The editor language of song scripts: TypeScript's colours and brackets,
 * apart from the patch language so that nothing of a patch's (slot folding,
 * its diagnostics) reaches a song.
 */
export const SONG_LANGUAGE = 'shoreline-song';

/** Registers the song language, with the tokens and brackets of TypeScript. */
export function registerSongLanguage(monaco: Monaco): IDisposable {
    if (
        !monaco.languages.getLanguages().some(({ id }) => id === SONG_LANGUAGE)
    ) {
        monaco.languages.register({
            aliases: ['Song script'],
            id: SONG_LANGUAGE,
        });
    }
    const typescript =
        import('@codingame/monaco-vscode-standalone-languages/languages/definitions/typescript/typescript.js');
    const tokens = monaco.languages.setMonarchTokensProvider(
        SONG_LANGUAGE,
        typescript.then(({ language }) => language),
    );
    let disposed = false;
    let configuration: IDisposable | null = null;
    void typescript.then(({ conf }) => {
        if (!disposed) {
            configuration = monaco.languages.setLanguageConfiguration(
                SONG_LANGUAGE,
                conf,
            );
        }
    });
    return {
        dispose() {
            disposed = true;
            tokens.dispose();
            configuration?.dispose();
        },
    };
}
