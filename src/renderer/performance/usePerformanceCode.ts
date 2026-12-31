import type { editor } from 'monaco-editor';
import { useEffect, useRef } from 'react';
import { useCustomMonaco } from '../hooks/useCustomMonaco';
import { performanceOutput } from '../video/PerformanceOutput';
import type { InlineBlockSource } from './inlineBlocks';
import { PerformanceCode, type PlacedControl } from './PerformanceCode';
import type { PerformanceViewSettings } from './settings';

/**
 * Lays the code of the buffer whose model is at `bufferPath` (null for the
 * buffer `codeEditor` shows) over the performance window's picture, drawn
 * with `settings`, with a widget for each of `controls` and the blocks of
 * `blockSources`, which stays the same array. Returns a function
 * that scrolls the performance view to an offset in that buffer's text (see
 * {@link PerformanceCode.reveal}).
 */
export function usePerformanceCode(
    codeEditor: editor.IStandaloneCodeEditor | null,
    bufferPath: string | null,
    settings: PerformanceViewSettings,
    controls: readonly PlacedControl[],
    blockSources: readonly InlineBlockSource[],
): (offset: number) => void {
    const monaco = useCustomMonaco();
    const codeRef = useRef<PerformanceCode | null>(null);

    // Each run owns the instance it creates. The effects below run after
    // this one and name `monaco` and `blockSources` as the instance's identity,
    // so a new instance is given everything again.
    useEffect(() => {
        if (monaco === null) return;
        const code = new PerformanceCode(monaco, blockSources);
        codeRef.current = code;
        performanceOutput.setCode(code);
        return () => {
            codeRef.current = null;
            performanceOutput.setCode(null);
            code.dispose();
        };
    }, [monaco, blockSources]);

    useEffect(() => {
        codeRef.current?.attach(codeEditor);
    }, [monaco, blockSources, codeEditor]);

    useEffect(() => {
        codeRef.current?.showBuffer(bufferPath);
    }, [monaco, blockSources, bufferPath]);

    useEffect(() => {
        codeRef.current?.setControls(controls);
    }, [monaco, blockSources, controls]);

    useEffect(() => {
        codeRef.current?.setLook(settings);
    }, [monaco, blockSources, settings]);

    useEffect(() => {
        performanceOutput.setCodeOpacity(
            settings.codeVisible ? settings.codeOpacity : 0,
        );
    }, [settings.codeVisible, settings.codeOpacity]);

    // The sources keep blocks up to date only while the audience can see them.
    useEffect(() => {
        const update = () => {
            const watched = performanceOutput.isOpen && settings.codeVisible;
            for (const source of blockSources) source.setWatched(watched);
        };
        update();
        return performanceOutput.subscribe(update);
    }, [blockSources, settings.codeVisible]);

    return (offset: number) => codeRef.current?.reveal(offset);
}
