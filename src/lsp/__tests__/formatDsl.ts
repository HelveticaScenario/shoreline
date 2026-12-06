import { resolvePrettierOptions } from '../../shared/dsl/prettierOptions';
import type { PrettierConfig } from '../../shared/ipcTypes';
import { formatShorelineText } from '../formatting';

/** Formats `code` with a user's Prettier config. */
export function formatDsl(
    code: string,
    userConfig: PrettierConfig = {},
): Promise<string> {
    return formatShorelineText(code, resolvePrettierOptions(userConfig));
}
