import { useEffect } from 'react';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { Schemas } from '../../../shared/dsl/schemaTypeResolver';
import type { FileTreeEntry } from '../../../shared/ipcTypes';
import type { WorkspaceAssetEntry } from '../../../lsp/protocol';
import type { AppTheme } from '../../themes/types';
import electronAPI from '../../electronAPI';
import { onWorkspaceRefresh } from '../../app/workspaceRefresh';
import { applyMonacoTheme } from '../monaco/theme';
import { configureJsonBuffers } from '../monaco/jsonBuffers';
import { setupPatchLanguage } from '../monaco/monacoLanguage';
import {
    pushAssetsToLsp,
    pushMidiDevicesToLsp,
    pushSettingsToLsp,
} from '../monaco/languageServer/languageClient';
import { registerKeybindingsCompletionProvider } from '../monaco/keybindingsCompletion';
import { registerKeybindingsDiagnostics } from '../monaco/keybindingsDiagnostics';
import type { EditorCodeFormat } from './codeFormat';

interface MonacoRegistrationsParams {
    monaco: Monaco | null;
    theme: AppTheme;
    /** The id `theme` is defined under, which the Editor selects. */
    themeId: string;
    /** The DSL's TypeScript declarations; null until they have loaded. */
    libSource: string | null;
    schemas: Schemas;
    codeFormat: EditorCodeFormat;
}

function collectWorkspaceAssets(
    tree: FileTreeEntry[],
): { path: string; kind: WorkspaceAssetEntry['kind'] }[] {
    return tree.flatMap((entry) => {
        if (entry.type === 'directory') {
            return collectWorkspaceAssets(entry.children ?? []);
        }
        const kind = entry.fileType;
        if (!kind || kind === 'patch') {
            return [];
        }
        const mapped: WorkspaceAssetEntry['kind'] =
            kind === 'wav' || kind === 'syx'
                ? kind
                : kind === 'image' || kind === 'video'
                  ? 'media'
                  : 'other';
        return [{ kind: mapped, path: `/${entry.path}` }];
    });
}

async function fetchWorkspaceAssets(): Promise<WorkspaceAssetEntry[]> {
    const tree = await electronAPI.filesystem.listFiles();
    const raw = collectWorkspaceAssets(tree);
    const syxPaths = raw.filter((a) => a.kind === 'syx').map((a) => a.path);
    const syxVoices =
        syxPaths.length > 0
            ? await electronAPI.filesystem.listSyxVoices(syxPaths)
            : [];
    const voicesByPath = new Map(syxVoices.map((v) => [v.path, v.names]));
    return raw.map((a) => {
        const voices = voicesByPath.get(a.path);
        return voices ? { ...a, voices } : a;
    });
}

/**
 * Owns everything registered on the shared Monaco instance: theme, JSON
 * schemas, keybindings.json completion/diagnostics, and the `shoreline-lsp`
 * language client + live settings/asset/MIDI sync.
 */
export function useMonacoRegistrations({
    monaco,
    theme,
    themeId,
    libSource,
    schemas,
    codeFormat,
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
        if (!monaco || !libSource || schemas.length === 0) {
            return;
        }
        const language = setupPatchLanguage(monaco);
        return () => language.dispose();
    }, [monaco, libSource, schemas]);

    useEffect(() => {
        pushSettingsToLsp(codeFormat.options);
    }, [codeFormat]);

    useEffect(() => {
        if (!monaco) {
            return;
        }
        let cancelled = false;
        const syncMidi = () => {
            void electronAPI.midi
                .listInputs()
                .then((inputs) => {
                    if (!cancelled) {
                        pushMidiDevicesToLsp(inputs.map((i) => i.name));
                    }
                })
                .catch(() => {});
        };
        const syncAssets = () => {
            void fetchWorkspaceAssets()
                .then((assets) => {
                    if (!cancelled) {
                        pushAssetsToLsp(assets);
                    }
                })
                .catch(() => {});
        };

        syncMidi();
        syncAssets();
        const unsubTree = onWorkspaceRefresh(syncAssets);
        return () => {
            cancelled = true;
            unsubTree();
        };
    }, [monaco]);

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
