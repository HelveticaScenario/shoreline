import { describe, expect, it, vi } from 'vitest';
import type { editor } from 'monaco-editor';
import { runYjsHistory } from '../yjsUndoCommand';
import type { YjsModelBinding } from '../yjsModelBinding';

interface Change {
    rangeOffset: number;
    text: string;
}

/** An editor whose model reports `changes` while the binding undoes. */
function setup(hydrated: boolean, changes: Change[]) {
    let listener: ((e: { changes: Change[] }) => void) | null = null;
    const model = {
        getPositionAt: (offset: number) => ({
            column: offset + 1,
            lineNumber: 1,
        }),
        onDidChangeContent: (fn: typeof listener) => {
            listener = fn;
            return { dispose: () => (listener = null) };
        },
    };
    const instance = {
        getModel: () => model,
        revealPositionInCenterIfOutsideViewport: vi.fn(),
        setPosition: vi.fn(),
    };
    const fire = () => listener?.({ changes });
    const binding = {
        getText: () => (hydrated ? 'text' : null),
        redo: vi.fn(() => (fire(), true)),
        undo: vi.fn(() => (fire(), true)),
    };
    return {
        binding,
        instance,
        run: (command: 'undo' | 'redo') =>
            runYjsHistory(
                instance as unknown as editor.ICodeEditor,
                binding as unknown as YjsModelBinding,
                'main.sl',
                command,
            ),
    };
}

describe('runYjsHistory', () => {
    it('puts the cursor after the earliest change and reveals it', () => {
        const { instance, run } = setup(true, [
            { rangeOffset: 40, text: 'late' },
            { rangeOffset: 10, text: 'abc' },
        ]);
        expect(run('undo')).toBe(true);
        const at = { column: 14, lineNumber: 1 };
        expect(instance.setPosition).toHaveBeenCalledWith(at);
        expect(
            instance.revealPositionInCenterIfOutsideViewport,
        ).toHaveBeenCalledWith(at);
    });

    it('leaves the cursor alone when nothing changed', () => {
        const { instance, run } = setup(true, []);
        expect(run('redo')).toBe(true);
        expect(instance.setPosition).not.toHaveBeenCalled();
    });

    it('declines a buffer whose doc is not hydrated, so Monaco undoes', () => {
        const { binding, run } = setup(false, []);
        expect(run('undo')).toBe(false);
        expect(binding.undo).not.toHaveBeenCalled();
    });
});
