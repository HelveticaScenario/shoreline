import { useEffect, useState } from 'react';
import type { editor } from 'monaco-editor';
import { formatPath } from '../../components/monaco/monacoHelpers';
import { useCustomMonaco } from '../../hooks/useCustomMonaco';
import { TapTempo } from '../tapTempo';
import { TempoChanges } from '../tempoChange';
import { showTappedTempo } from '../transportStore';

/** Takes a tap of the header's tempo at `atMs`, and sets the tempo that the
 *  taps are at from the second one on. */
export function useTapTempo({
    activeBufferId,
    editorInstance,
    showError,
}: {
    activeBufferId: string | undefined;
    editorInstance: editor.IStandaloneCodeEditor | null;
    showError: (message: string) => void;
}): (atMs: number) => void {
    const monaco = useCustomMonaco();
    const [taps] = useState(() => new TapTempo());
    const [changes] = useState(() => new TempoChanges());
    useEffect(() => () => changes.end(), [changes]);

    return (atMs) => {
        const bpm = taps.tap(atMs);
        if (bpm === null) {
            return;
        }
        void changes.change(bpm, {
            activeBufferId,
            editor: editorInstance,
            modelOf: (bufferId) =>
                monaco?.editor.getModel(
                    monaco.Uri.parse(formatPath(bufferId)),
                ) ?? null,
            showError,
            showTempo: showTappedTempo,
        });
    };
}
