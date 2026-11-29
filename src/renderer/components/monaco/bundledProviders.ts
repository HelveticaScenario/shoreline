import type { Monaco } from '../../hooks/useCustomMonaco';

/**
 * Turn off the bundled JavaScript providers that Shoreline replaces: hover,
 * completion and signature help (`jsDocLinkProviders`) and rename
 * (`renameProvider`). The bundled language service reads its mode
 * configuration once, when the first JavaScript model activates the
 * language, and never again, so this must run before any model exists;
 * otherwise both sets of providers answer and every suggestion and doc
 * shows twice.
 */
export function disableReplacedJavascriptProviders(monaco: Monaco) {
    const defaults = monaco.typescript.javascriptDefaults;
    defaults.setModeConfiguration({
        ...defaults.modeConfiguration,
        completionItems: false,
        hovers: false,
        rename: false,
        signatureHelp: false,
    });
}
