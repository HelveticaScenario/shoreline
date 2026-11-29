import type { Monaco } from '../../hooks/useCustomMonaco';

/**
 * Turn off the bundled TypeScript providers that Shoreline replaces for
 * patches: hover, completion and signature help (`jsDocLinkProviders`) and
 * rename (`renameProvider`). The bundled language service reads its mode
 * configuration once, when the first TypeScript model activates the
 * language, and never again, so this must run before any model exists;
 * otherwise both sets of providers answer and every suggestion and doc
 * shows twice.
 */
export function disableReplacedProviders(monaco: Monaco) {
    const defaults = monaco.typescript.typescriptDefaults;
    defaults.setModeConfiguration({
        ...defaults.modeConfiguration,
        completionItems: false,
        hovers: false,
        rename: false,
        signatureHelp: false,
    });
}
