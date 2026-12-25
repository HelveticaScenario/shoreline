import { useEffect } from 'react';
import type { editor } from 'monaco-editor';
import type { StepLocations } from '../../../shared/ipcTypes';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { trackCodeBacking } from '../monaco/codeBacking';
import { formatPath } from '../monaco/monacoHelpers';
import { fetchModuleStates } from '../../app/moduleStates';
import { startModuleStatePolling } from '../monaco/moduleStateTracking';

interface CodeDecorationsParams {
    editor: editor.IStandaloneCodeEditor | null;
    /** The buffer whose patch is playing, or null. */
    highlightedBufferId: string | null;
    monaco: Monaco | null;
    /** Where that patch's pattern steps are written. */
    stepLocations: StepLocations | null;
}

/**
 * Keeps the decorations drawn on the code itself: the highlights of the
 * steps the running patch is playing, and the backing behind each line's
 * text.
 */
export function useCodeDecorations({
    editor,
    highlightedBufferId,
    monaco,
    stepLocations,
}: CodeDecorationsParams) {
    // The highlights go on the playing buffer's model whether or not the
    // editor shows it, so the performance window shows them too.
    useEffect(() => {
        if (!monaco || !highlightedBufferId || !stepLocations) {
            return;
        }
        const uri = monaco.Uri.parse(formatPath(highlightedBufferId));
        return startModuleStatePolling({
            getModel: () => monaco.editor.getModel(uri),
            getModuleStates: fetchModuleStates,
            stepLocations,
        });
    }, [highlightedBufferId, monaco, stepLocations]);

    useEffect(() => {
        if (!editor) {
            return;
        }
        return trackCodeBacking(editor);
    }, [editor]);
}
