import type * as TS from 'typescript';

/** Declarations whose name the qualified name of a member includes. */
function isNamedDeclaration(
    ts: typeof TS,
    node: TS.Node,
): node is TS.NamedDeclaration & { name: TS.Identifier } {
    return (
        (ts.isModuleDeclaration(node) ||
            ts.isClassDeclaration(node) ||
            ts.isInterfaceDeclaration(node) ||
            ts.isTypeAliasDeclaration(node) ||
            ts.isEnumDeclaration(node) ||
            ts.isFunctionDeclaration(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isMethodSignature(node) ||
            ts.isPropertyDeclaration(node) ||
            ts.isPropertySignature(node) ||
            ts.isVariableDeclaration(node)) &&
        node.name !== undefined &&
        ts.isIdentifier(node.name)
    );
}

/**
 * The qualified name of the declaration named at `position` in `sourceFile`
 * (`$mi`, `ModuleChainMi.chorus`, `LpfOutputsOf._24db`), read from the
 * declarations it sits in: a lib declares its names globally, so no checker
 * is needed.
 */
export function libDeclarationName(
    ts: typeof TS,
    sourceFile: TS.SourceFile,
    position: number,
): string | null {
    const nodeAt = (node: TS.Node): TS.Node | undefined =>
        node.getStart(sourceFile) <= position && position < node.end
            ? (ts.forEachChild(node, nodeAt) ?? node)
            : undefined;
    const name = nodeAt(sourceFile);
    const declaration = name?.parent;
    if (
        !name ||
        !declaration ||
        !isNamedDeclaration(ts, declaration) ||
        declaration.name !== name
    ) {
        return null;
    }
    const names: string[] = [];
    for (let node: TS.Node = declaration; node; node = node.parent) {
        // `declare global { … }` names nothing: what it declares is global.
        const isGlobalBlock =
            ts.isModuleDeclaration(node) &&
            (node.flags & ts.NodeFlags.GlobalAugmentation) !== 0;
        if (isNamedDeclaration(ts, node) && !isGlobalBlock) {
            names.unshift(node.name.text);
        }
        // A type literal's members belong to an anonymous type, named by the
        // variable it types, or else by the type alias or interface it sits
        // in, from which the walk goes on.
        if (ts.isTypeLiteralNode(node)) {
            const variable = node.parent;
            if (
                ts.isVariableDeclaration(variable) &&
                variable.type === node &&
                ts.isIdentifier(variable.name)
            ) {
                names.unshift(variable.name.text);
                break;
            }
            let owner: TS.Node | undefined = node.parent;
            while (
                owner &&
                !ts.isTypeAliasDeclaration(owner) &&
                !ts.isInterfaceDeclaration(owner)
            ) {
                owner = owner.parent;
            }
            if (!owner) {
                names.unshift('__type');
                break;
            }
            names.unshift(owner.name.text);
            node = owner;
        }
    }
    return names.length > 0 ? names.join('.') : null;
}
