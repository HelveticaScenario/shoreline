import { useEffect, useEffectEvent } from 'react';
import type { editor } from 'monaco-editor';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { keepParsing } from './structuralEdits';

/** Keeps the shown patch one that parses while `enabled`. */
export function useStructuralEditing({
    editor,
    enabled,
    isWriting,
    monaco,
}: {
    editor: editor.IStandaloneCodeEditor | null;
    enabled: boolean;
    /** Whether the app is writing a buffer's text into its model. */
    isWriting: () => boolean;
    monaco: Monaco | null;
}): void {
    const isAppWrite = useEffectEvent(() => isWriting());
    useEffect(() => {
        if (!editor || !monaco || !enabled) {
            return;
        }
        return keepParsing(editor, monaco, () => isAppWrite());
    }, [editor, monaco, enabled]);
}
