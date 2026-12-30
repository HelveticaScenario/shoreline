// @vitest-environment jsdom

import { afterEach, describe, expect, test } from 'vitest';
import { readUnsavedBuffers } from '../buffers';

afterEach(() => localStorage.clear());

const restore = (snapshots: readonly object[]) => {
    localStorage.setItem('modular_unsaved_buffers', JSON.stringify(snapshots));
    return readUnsavedBuffers();
};

describe('a buffer restored from the last session', () => {
    test('has one kind of line ending, and is unsaved only if its text is', () => {
        const file = { filePath: '/w/a.sl', id: '/w/a.sl', kind: 'file' };
        const [saved, edited, unknown, untitled] = restore([
            { ...file, content: 'a: 1\r\nb: 2', savedContent: 'a: 1\nb: 2' },
            { ...file, content: 'a: 1\r\nb: 3', savedContent: 'a: 1\r\nb: 2' },
            { ...file, content: 'a: 1' },
            { content: 'a: 1\r\n', id: 'untitled-1', kind: 'untitled' },
        ]);
        expect(saved).toMatchObject({ content: 'a: 1\nb: 2', dirty: false });
        expect(edited).toMatchObject({ content: 'a: 1\nb: 3', dirty: true });
        expect(unknown).toMatchObject({ dirty: true, savedContent: null });
        expect(untitled.content).toBe('a: 1\n');
    });
});
