import { afterEach, describe, expect, test, vi } from 'vitest';

import { contextKeys, evaluateWhen } from './contextKey';

// The service is a global singleton.
afterEach(() => {
    contextKeys.reset();
});

describe('ContextKeyService', () => {
    test('stores, overwrites and clears keys', () => {
        contextKeys.setMany({ a: 1, b: 2, c: 3 });
        contextKeys.set('a', false);
        contextKeys.unset('b');

        expect(contextKeys.get('a')).toBe(false);
        expect(contextKeys.get('b')).toBeUndefined();
        expect(contextKeys.get('c')).toBe(3);
    });

    test('evaluateWhen reads through the global service', () => {
        contextKeys.set('editorFocused', true);
        expect(evaluateWhen('editorFocused')).toBe(true);

        contextKeys.set('editorFocused', false);
        expect(evaluateWhen('editorFocused')).toBe(false);

        expect(evaluateWhen('')).toBe(true);
        expect(evaluateWhen(undefined)).toBe(true);
    });

    test('a malformed when-clause never applies', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            expect(evaluateWhen('a ==')).toBe(false);
            expect(evaluateWhen('a =~ b')).toBe(false);
        } finally {
            warn.mockRestore();
        }
    });
});
