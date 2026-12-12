import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { buildDeclarations } from '../typescriptLibGen';
import { EXPERIMENTAL_NOTICE } from '../../../shared/dsl/experimental';
import { dslModules } from '../../../shared/dsl/dslModuleDocs';
import {
    functionName,
    functionToReferenceEntry,
    moduleToReferenceEntry,
} from '../../../shared/dsl/referenceDocs';
import type { Schema } from '../../../shared/dsl/schemaTypeResolver';

/** The JSDoc block directly above the declaration matching `declaration`. */
function jsDocAbove(source: string, declaration: RegExp): string {
    const match = declaration.exec(source);
    expect(match, `no declaration matching ${declaration}`).not.toBeNull();
    const before = source.slice(0, match!.index);
    return before.slice(before.lastIndexOf('/**'));
}

describe('experimental module docs', () => {
    const source = buildDeclarations(schemas).libSource;
    const experimental = schemas.filter((s) => s.experimental);

    test('the schemas mark at least one module experimental', () => {
        expect(experimental.map((s) => s.name)).toContain('$comp');
    });

    test('an experimental factory leads with the notice and carries the tag', () => {
        const doc = jsDocAbove(source, /export function \$comp\(/);
        expect(doc.split('\n')[1].trim()).toBe(`* ${EXPERIMENTAL_NOTICE}`);
        expect(doc).toMatch(/\* @experimental\n/);
    });

    test('its chain method carries the same marker', () => {
        const doc = jsDocAbove(source, /^\s*comp\(/m);
        expect(doc.split('\n')[1].trim()).toBe(`* ${EXPERIMENTAL_NOTICE}`);
        expect(doc).toMatch(/\* @experimental\n/);
    });

    test('an experimental DSL-built module carries both', () => {
        const doc = jsDocAbove(source, /function \$grid\(/);
        expect(doc.split('\n')[1].trim()).toBe(`* ${EXPERIMENTAL_NOTICE}`);
        expect(doc).toMatch(/\* @experimental\n/);
    });

    test('a stable module has neither', () => {
        const doc = jsDocAbove(source, /export function \$sine\(/);
        expect(doc).not.toContain(EXPERIMENTAL_NOTICE);
        expect(doc).not.toContain('@experimental');
    });

    test('the reference entry carries the flag', () => {
        const entry = (name: string) =>
            moduleToReferenceEntry(
                schemas.find((s) => s.name === name) as Schema,
            );
        expect(entry('$comp').experimental).toBe(true);
        expect(entry('$sine').experimental).toBe(false);
        const grid = dslModules(schemas).find(
            (fn) => functionName(fn) === '$grid',
        );
        expect(functionToReferenceEntry(grid!).experimental).toBe(true);
    });
});
