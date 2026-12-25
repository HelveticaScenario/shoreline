import { describe, expect, it } from 'vitest';
import {
    isSessionUntitledPath,
    normalizeSessionRelPath,
    toSessionRelativePath,
} from './sessionPaths';

describe('session path normalization', () => {
    it('keeps a workspace file named like an untitled buffer a file', () => {
        expect(normalizeSessionRelPath('untitled-2')).toBe('untitled-2');
        expect(normalizeSessionRelPath('/untitled-2')).toBe('untitled-2');
        expect(
            isSessionUntitledPath(normalizeSessionRelPath('untitled-2')),
        ).toBe(false);
    });

    it('keeps the canonical untitled buffer path', () => {
        expect(normalizeSessionRelPath('untitled:3')).toBe('untitled:3');
        expect(normalizeSessionRelPath('UNTITLED:3')).toBe('untitled:3');
    });

    it('maps a renderer untitled buffer id to the canonical path', () => {
        expect(toSessionRelativePath('/ws', 'untitled-4')).toBe('untitled:4');
        expect(toSessionRelativePath('/ws', '/ws/untitled-4')).toBe(
            'untitled-4',
        );
    });
});
