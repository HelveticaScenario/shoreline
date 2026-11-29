import { describe, expect, test } from 'vitest';
import { MAX_SHOWN_REPEAT as ENGINE_MAX_SHOWN_REPEAT } from '@modular/core';
import { MAX_SHOWN_REPEAT } from './pianorollTypes';

describe('piano roll limits', () => {
    test("match the engine's", () => {
        expect(MAX_SHOWN_REPEAT).toBe(ENGINE_MAX_SHOWN_REPEAT);
    });
});
