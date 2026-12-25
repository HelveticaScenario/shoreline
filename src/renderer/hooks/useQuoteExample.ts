import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import { requote } from '../../lang/requote';
import { useSettings } from '../settings/SettingsContext';

/** Quotes DSL code shown to the user, such as an example, in the quote
 *  style Format Document uses. */
export function useQuoteExample(): (code: string) => string {
    const { prettierConfig } = useSettings();
    const quotes = resolvePrettierOptions(prettierConfig).quotes;
    return (code: string) => requote(code, quotes);
}
