import ts from 'typescript';
import { expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { buildLibSource } from '../../../../main/dsl/typescriptLibGen';
import type { ModuleSchema } from '@modular/core';
import { libDeclarationName } from '../declarationName';
import { docsNames, docsTargetForDeclaration } from '../definitionDocs';

/** How the checker names a member of an anonymous type literal. */
const ANONYMOUS = '__type.';

/**
 * The checker's name for the declaration at `position`, the reference
 * answer: its fully qualified name, with a member of an anonymous type
 * literal named after the type alias or interface the literal belongs to.
 */
function checkedName(
    program: ts.Program,
    fileName: string,
    position: number,
): string | null {
    const sourceFile = program.getSourceFile(fileName)!;
    const nodeAt = (node: ts.Node): ts.Node | undefined =>
        node.getStart(sourceFile) <= position && position < node.end
            ? (ts.forEachChild(node, nodeAt) ?? node)
            : undefined;
    const node = nodeAt(sourceFile);
    const checker = program.getTypeChecker();
    const symbol = node && checker.getSymbolAtLocation(node);
    if (!symbol) {
        return null;
    }
    const qualified = (s: ts.Symbol) =>
        checker.getFullyQualifiedName(s).replace(/^global\./, '');
    const name = qualified(symbol);
    if (!name.startsWith(ANONYMOUS)) {
        return name;
    }
    let owner = symbol.declarations?.[0]?.parent;
    while (
        owner &&
        !ts.isTypeAliasDeclaration(owner) &&
        !ts.isInterfaceDeclaration(owner)
    ) {
        owner = owner.parent;
    }
    const ownerSymbol = owner && checker.getSymbolAtLocation(owner.name);
    return ownerSymbol
        ? `${qualified(ownerSymbol)}.${name.slice(ANONYMOUS.length)}`
        : name;
}

test('a lib declaration is named as the checker names it', () => {
    const fileName = '/dsl-lib.d.ts';
    const program = ts.createProgram({
        host: {
            ...ts.createCompilerHost({}),
            fileExists: (f) => f === fileName,
            getSourceFile: (f, target) =>
                f === fileName
                    ? ts.createSourceFile(
                          f,
                          buildLibSource(schemas),
                          target,
                          true,
                      )
                    : undefined,
            readFile: () => undefined,
        },
        options: { noLib: true, types: [] },
        rootNames: [fileName],
    });
    const sourceFile = program.getSourceFile(fileName)!;
    const positions: number[] = [];
    const visit = (node: ts.Node) => {
        const name = (node as ts.NamedDeclaration).name;
        if (name && ts.isIdentifier(name) && name.parent === node) {
            positions.push(name.getStart(sourceFile));
        }
        ts.forEachChild(node, visit);
    };
    visit(sourceFile);
    const named = positions.filter(
        (p) => libDeclarationName(ts, sourceFile, p) !== null,
    );
    expect(named.length).toBeGreaterThan(1000);
    const differing = named
        .map((p) => [
            libDeclarationName(ts, sourceFile, p),
            checkedName(program, fileName, p),
        ])
        .filter(([syntactic, checked]) => syntactic !== checked);
    expect(differing).toEqual([]);
});

test('a member of an anonymous type is named after the type it belongs to, and opens its module', () => {
    const lib = ts.createSourceFile(
        '/lib.d.ts',
        buildLibSource(schemas),
        ts.ScriptTarget.ESNext,
        true,
    );
    const owner = lib.text.search(/\btype LpfOutputsOf\b/);
    const name = libDeclarationName(ts, lib, lib.text.indexOf('_24db', owner));
    expect(name).toBe('LpfOutputsOf._24db');
    expect(
        docsTargetForDeclaration(name!, docsNames(schemas as ModuleSchema[])),
    ).toEqual({ name: '$lpf', symbolType: 'module' });
});
