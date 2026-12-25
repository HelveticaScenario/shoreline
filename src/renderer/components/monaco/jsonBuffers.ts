import type { Monaco } from '../../hooks/useCustomMonaco';
import { KEYBINDINGS_SCHEMA } from './keybindingsSchema';

/** Shoreline's JSON buffer, keybindings.json, is JSONC: comments and trailing
 *  commas are not errors. */
export function configureJsonBuffers(monaco: Monaco) {
    monaco.json.jsonDefaults.setDiagnosticsOptions({
        allowComments: true,
        schemas: [
            {
                fileMatch: ['keybindings.json'],
                schema: KEYBINDINGS_SCHEMA,
                uri: 'shoreline://schemas/keybindings.json',
            },
        ],
        trailingCommas: 'ignore',
        validate: true,
    });
}
