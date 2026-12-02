import type { PrettierConfig } from '../../../shared/ipcTypes';
import {
    DEFAULT_PRETTIER_OPTIONS,
    type ResolvedPrettierOptions,
    resolvePrettierOptions,
} from '../../../shared/dsl/prettierOptions';
import { codeStyleFromPrettier } from '../../dsl/listEdits';

/**
 * Everything the editor reads from the user's Prettier config. The component
 * derives it once and passes it to its hooks.
 */
export interface EditorCodeFormat {
    /** The effective options Format Document and generated code follow. */
    options: ResolvedPrettierOptions;
    /** The quote character an inserted string literal opens with. */
    quote: string;
    tabSize: number;
}

export function editorCodeFormat(config: PrettierConfig): EditorCodeFormat {
    const options = resolvePrettierOptions(config);
    return {
        options,
        quote: codeStyleFromPrettier(options).quote,
        tabSize: options.tabWidth ?? DEFAULT_PRETTIER_OPTIONS.tabWidth,
    };
}
