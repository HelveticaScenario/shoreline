import { useEffect } from 'react';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { Schemas } from '../../../shared/dsl/schemaTypeResolver';
import type { AppTheme } from '../../themes/types';
import { applyMonacoTheme } from '../monaco/theme';
import { configureJsonBuffers } from '../monaco/jsonBuffers';
import { registerDocsPageText } from '../monaco/languageServer/docsPageText';
import { setupPatchLanguage } from '../monaco/monacoLanguage';
import { registerKeybindingsCompletionProvider } from '../monaco/keybindingsCompletion';
import { registerKeybindingsDiagnostics } from '../monaco/keybindingsDiagnostics';

interface MonacoRegistrationsParams {
    monaco: Monaco | null;
    theme: AppTheme;
    /** The id `theme` is defined under, which the Editor selects. */
    themeId: string;
    /** The module schemas; empty until they have loaded. */
    schemas: Schemas;
}

/**
 * Owns everything registered on the shared Monaco instance: theme, JSON
 * schemas, keybindings.json completion and diagnostics, the patch language
 * with its language client, and the text of docs pages.
 */
export function useMonacoRegistrations({
    monaco,
    theme,
    themeId,
    schemas,
}: MonacoRegistrationsParams) {
    useEffect(() => {
        if (!monaco) {
            return;
        }
        applyMonacoTheme(monaco, theme, themeId);
    }, [monaco, theme, themeId]);

    useEffect(() => {
        if (!monaco) {
            return;
        }
        configureJsonBuffers(monaco);
    }, [monaco]);

    useEffect(() => {
        if (!monaco) {
            return;
        }
        const language = setupPatchLanguage(monaco);
        return () => language.dispose();
    }, [monaco]);

    useEffect(() => {
        if (!monaco || schemas.length === 0) {
            return;
        }
        const pages = registerDocsPageText(schemas);
        return () => pages.dispose();
    }, [monaco, schemas]);

    // Autocomplete command ids and `when` context keys in the keybindings.json
    // buffer, and flag unsupported `when` operators as warnings. Both scope
    // themselves to that model.
    useEffect(() => {
        if (!monaco) {
            return;
        }
        const provider = registerKeybindingsCompletionProvider(monaco);
        const diagnostics = registerKeybindingsDiagnostics(monaco);
        return () => {
            provider.dispose();
            diagnostics.dispose();
        };
    }, [monaco]);
}
