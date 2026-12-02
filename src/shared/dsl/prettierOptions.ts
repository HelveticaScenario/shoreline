import type { PrettierConfig, QuoteStyle } from '../ipcTypes';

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

/** Converts user Prettier config into `shoreline-lsp` settings keys. */
export function toLspPrettierSettings(userConfig: PrettierConfig = {}) {
    const resolved = resolvePrettierOptions(userConfig);
    return {
        printWidth: resolved.printWidth,
        semi: resolved.semi,
        shorelineQuoteStyle: resolved.quotes,
        shorelineWetSameLine: resolved.wetOnSameLine,
        tabWidth: resolved.tabWidth,
        trailingComma: resolved.trailingComma,
    };
}
