/**
 * Tests for formatPath, which turns a buffer identifier into the file:// model
 * URI Monaco uses. Untitled buffers and .sl patches become .mjs so they are
 * treated as ES modules; .js, .mjs and .json are preserved.
 */
import { describe, expect, test } from 'vitest';
import { formatPath } from './monacoHelpers';

describe('formatPath', () => {
    test('preserves .json so JSON buffers keep a JSON model URI', () => {
        expect(formatPath('keybindings.json')).toBe('file:///keybindings.json');
        expect(formatPath('/Users/x/keybindings.json')).toBe(
            'file:///Users/x/keybindings.json',
        );
        expect(formatPath('config.json')).toBe('file:///config.json');
    });

    test('appends .mts to every patch, so the worker reads it as TypeScript', () => {
        expect(formatPath('untitled-1')).toBe('file:///untitled-1.mts');
        expect(formatPath('/abs/patch.sl')).toBe('file:///abs/patch.sl.mts');
        expect(formatPath('/abs/patch.js')).toBe('file:///abs/patch.js.mts');
        expect(formatPath('/abs/patch.mjs')).toBe('file:///abs/patch.mjs.mts');
    });
});
