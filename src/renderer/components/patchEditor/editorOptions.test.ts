import { expect, test } from 'vitest';
import { patchEditorOptions } from './editorOptions';

test('unusual line terminators leave the buffer unasked', () => {
    const options = patchEditorOptions({
        cursorStyle: 'line',
        font: 'Fira Code',
        fontLigatures: false,
        fontSize: 14,
        structuralEditing: false,
    });
    expect(options.unusualLineTerminators).toBe('auto');
});
