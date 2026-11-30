import { describe, expect, it } from 'vitest';

import { previousModuleId } from './panelSetup';

describe('previousModuleId', () => {
    const setup = (remap: Record<string, string>) => ({ moduleIdRemap: remap });

    it('follows the engine instance across a renumbering', () => {
        expect(previousModuleId(setup({ '$eq-1': '$eq-2' }), '$eq-2')).toBe(
            '$eq-1',
        );
    });

    it('treats an id now naming a different instance as new', () => {
        expect(
            previousModuleId(setup({ '$eq-1': '$eq-2' }), '$eq-1'),
        ).toBeNull();
    });

    it('keeps an unchanged id', () => {
        expect(previousModuleId(setup({}), '$eq-1')).toBe('$eq-1');
    });
});
