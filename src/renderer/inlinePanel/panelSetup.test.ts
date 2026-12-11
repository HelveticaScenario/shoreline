import { describe, expect, it } from 'vitest';

import { previousModuleId, withList } from './panelSetup';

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

describe('withList', () => {
    it('gives params that leave the list unset an empty one', () => {
        const cable = { module: '$saw-1', port: 'output', type: 'cable' };
        const params: { input: object; sections?: unknown[] } = {
            input: cable,
        };
        expect(withList(params, 'sections')).toEqual({
            input: cable,
            sections: [],
        });
        expect(params).toEqual({ input: cable });
    });

    it('keeps a list that is set', () => {
        expect(withList({ sections: [[1]] }, 'sections')).toEqual({
            sections: [[1]],
        });
    });
});
