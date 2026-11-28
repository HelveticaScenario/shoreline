import ts from 'typescript';
import { expect, test } from 'vitest';
import schemas from '@modular/core/schemas.json';
import { buildLibSource } from '../../../../main/dsl/typescriptLibGen';
import { libDeclarationName } from '../declarationName';

/** The checker's name for the declaration at `position`, the reference answer. */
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
    return symbol
        ? checker.getFullyQualifiedName(symbol).replace(/^global\./, '')
        : null;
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
