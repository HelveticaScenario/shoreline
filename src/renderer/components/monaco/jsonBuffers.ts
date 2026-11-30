import type { Monaco } from '../../hooks/useCustomMonaco';

/** Shoreline's JSON buffer, keybindings.json, is JSONC: comments and trailing
 *  commas are not errors. */
export function configureJsonBuffers(monaco: Monaco) {
    monaco.json.jsonDefaults.setDiagnosticsOptions({
        allowComments: true,
        trailingCommas: 'ignore',
        validate: true,
    });
}
