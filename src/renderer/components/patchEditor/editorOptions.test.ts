import { expect, test } from 'vitest';
import { patchEditorOptions } from './editorOptions';

test('unusual line terminators leave the buffer unasked', () => {
    const options = patchEditorOptions({
        cursorStyle: 'line',
        font: 'Fira Code',
        fontLigatures: false,
        fontSize: 14,
    });
    expect(options.unusualLineTerminators).toBe('auto');
    expect(options.wordSeparators).toBeUndefined();

    const sl2Options = patchEditorOptions({
        cursorStyle: 'line',
        dialect: 'sl2',
        font: 'Fira Code',
        fontLigatures: false,
        fontSize: 14,
    });
    expect(sl2Options.wordSeparators).toBeDefined();
    expect(sl2Options.wordSeparators).not.toContain('~');
});
