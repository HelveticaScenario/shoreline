import ts from 'typescript';
import { describe, expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import type { ModuleSchema } from '@modular/core';
import { buildLibSource } from '../../../main/dsl/typescriptLibGen';
import { declarationNameAt } from './declarationName';
import { docsNames, docsTargetForDeclaration } from './definitionDocs';

/** The declaration name of the first `needle` in `code`, against the DSL lib. */
function nameAt(code: string, needle: string): string | null {
    const files: Record<string, string> = {
        '/lib.d.ts': buildLibSource(schemas),
        '/patch.ts': code,
    };
    const host = ts.createCompilerHost({});
    const read = host.getSourceFile.bind(host);
    host.getSourceFile = (name, language) =>
        files[name] !== undefined
            ? ts.createSourceFile(name, files[name], language, true)
            : read(name, language);
    host.fileExists = (name) =>
        files[name] !== undefined || ts.sys.fileExists(name);
    const program = ts.createProgram(
        ['/lib.d.ts', '/patch.ts'],
        { target: ts.ScriptTarget.ESNext },
        host,
    );
    return declarationNameAt(ts, program, '/patch.ts', code.indexOf(needle));
}

describe('declarationNameAt', () => {
    test('names a member of an anonymous type after the type it belongs to', () => {
        const name = nameAt("const f = $saw('c2').lpf('c4')._24db", '_24db');
        expect(name).toBe('LpfOutputsOf._24db');
        expect(
            docsTargetForDeclaration(
                name!,
                docsNames(schemas as ModuleSchema[]),
            ),
        ).toEqual({ name: '$lpf', symbolType: 'module' });
    });

    test('names a global by itself', () => {
        expect(nameAt("const t = $sine('c4')", '$sine')).toBe('$sine');
    });
});
