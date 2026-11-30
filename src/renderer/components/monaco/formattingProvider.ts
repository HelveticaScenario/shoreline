import * as prettier from 'prettier/standalone';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { PrettierConfig, QuoteStyle } from '../../../shared/ipcTypes';
import { PATCH_LANGUAGE } from './patchLanguage';
import { SHORELINE_PARSER, SHORELINE_PLUGINS } from './shorelinePrettier';

export const DEFAULT_PRETTIER_OPTIONS = {
    printWidth: 60,
    quotes: 'single' as QuoteStyle,
    semi: false,
    tabWidth: 2,
    trailingComma: 'all' as const,
    wetOnSameLine: true,
};

/** The quote a config asks for. `quotes` decides it; a config without one
 *  may still carry Prettier's own `singleQuote`. */
function quoteStyleOf(config: PrettierConfig): QuoteStyle {
    if (config.quotes) {
        return config.quotes;
    }
    return config.singleQuote === false
        ? 'double'
        : DEFAULT_PRETTIER_OPTIONS.quotes;
}

/** The editor's effective Prettier options: the user's over the defaults,
 *  with Prettier's `singleQuote` derived from `quotes`. Backtick strings
 *  keep single quotes where the syntax requires a quoted string. */
export function resolvePrettierOptions(userConfig: PrettierConfig = {}) {
    const quotes = quoteStyleOf(userConfig);
    return {
        ...DEFAULT_PRETTIER_OPTIONS,
        ...userConfig,
        quotes,
        singleQuote: quotes !== 'double',
    };
}

export type ResolvedPrettierOptions = ReturnType<typeof resolvePrettierOptions>;

/** Format DSL source the way Format Document does. */
export async function formatDsl(
    code: string,
    userConfig: PrettierConfig = {},
): Promise<string> {
    const formatted = await prettier.format(code, {
        ...resolvePrettierOptions(userConfig),
        // Parser and plugins must not be overridden
        parser: SHORELINE_PARSER,
        plugins: SHORELINE_PLUGINS,
    });
    return formatted.trimEnd();
}

export function registerDslFormattingProvider(
    monaco: Monaco,
    getConfig: () => PrettierConfig,
) {
    return monaco.languages.registerDocumentFormattingEditProvider(
        PATCH_LANGUAGE,
        {
            async provideDocumentFormattingEdits(model) {
                return [
                    {
                        range: model.getFullModelRange(),
                        text: await formatDsl(model.getValue(), getConfig()),
                    },
                ];
            },
        },
    );
}
