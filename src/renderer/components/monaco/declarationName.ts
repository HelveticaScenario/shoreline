import type * as TS from 'typescript';

/**
 * The fully qualified name of the declaration at `position` in `fileName`,
 * as `$mi` or `ModuleChainMi.chorus`, or null where nothing is declared.
 */
export function declarationNameAt(
    ts: typeof TS,
    program: TS.Program,
    fileName: string,
    position: number,
): string | null {
    const sourceFile = program.getSourceFile(fileName);
    if (!sourceFile) {
        return null;
    }
    const nodeAt = (node: TS.Node): TS.Node | undefined =>
        node.getStart(sourceFile) <= position && position < node.end
            ? (ts.forEachChild(node, nodeAt) ?? node)
            : undefined;
    const node = nodeAt(sourceFile);
    const checker = program.getTypeChecker();
    const symbol = node && checker.getSymbolAtLocation(node);
    if (!symbol) {
        return null;
    }
    const qualified = (s: TS.Symbol) =>
        checker.getFullyQualifiedName(s).replace(/^global\./, '');
    const name = qualified(symbol);
    if (!name.startsWith(ANONYMOUS)) {
        return name;
    }
    // A member of an anonymous type literal is named after the type alias or
    // interface the literal belongs to.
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

/** How the checker names a member of an anonymous type literal. */
const ANONYMOUS = '__type.';
