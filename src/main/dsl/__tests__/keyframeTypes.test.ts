import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';

import { schemaToTypeExpr } from '../../../shared/dsl/schemaTypeResolver';
import { KEYFRAME_CURVE_TYPE, KEYFRAME_TYPE } from '../keyframeTypes';

/** A declared union without its slot labels, spaces or leading bar. */
function unlabelled(type: string): string {
    return type
        .replace(/\b\w+: /g, '')
        .replace(/\s+/g, '')
        .replace(/^\|/, '');
}

describe('keyframe types', () => {
    const keyframes = (schemas as { name: string; paramsSchema: any }[]).find(
        (s) => s.name === '$keyframes',
    )!.paramsSchema;
    const expr = (def: string) =>
        schemaToTypeExpr(keyframes.$defs[def], keyframes).replace(/\s+/g, '');

    test('match the engine schema', () => {
        expect(unlabelled(KEYFRAME_TYPE)).toBe(expr('KeyframeSchema'));
        expect(unlabelled(KEYFRAME_CURVE_TYPE)).toBe(expr('KeyframeCurve'));
    });

    test('name the keyframes param', () => {
        expect(
            schemaToTypeExpr(keyframes.properties.keyframes, keyframes),
        ).toBe('Keyframe[]');
    });
});
