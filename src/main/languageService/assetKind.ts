/**
 * The kind of file a string literal in a patch names, told from the DSL call
 * it is a positional argument of. Path completion offers only files of it.
 */

import ts from 'typescript';
import type { AssetKind } from '../../shared/assetFiles';
import type { SignalSiteTables } from '../../shared/dsl/signalSites';

/**
 * The file kind the string literal holding `position` in the patch `text`
 * names, when it is written straight as a positional argument of a call that
 * takes a file, or of the chain form of a module that does, which reads its
 * receiver as argument 0.
 */
export function assetKindAt(
    text: string,
    position: number,
    { assets, modules }: SignalSiteTables,
): AssetKind | undefined {
    const sourceFile = ts.createSourceFile(
        'patch.ts',
        text,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS,
    );
    const literal = literalAt(sourceFile, position);
    const call = literal?.parent;
    if (!call || !ts.isCallExpression(call)) {
        return undefined;
    }
    const index = call.arguments.indexOf(literal);
    if (index === -1) {
        return undefined;
    }

    const names: string[] = [];
    let node: ts.Expression = call.expression;
    while (ts.isPropertyAccessExpression(node)) {
        names.unshift(node.name.text);
        node = node.expression;
    }
    if (ts.isIdentifier(node)) {
        const direct = [node.text, ...names].join('.');
        if (Object.hasOwn(assets, direct)) {
            return assets[direct][index];
        }
    }
    // `sig.mi.sixOp(voice)`: the longest trailing path that names a module.
    for (let start = 0; start < names.length; start++) {
        const name = `$${names.slice(start).join('.')}`;
        if (modules[name]?.chainable && Object.hasOwn(assets, name)) {
            return assets[name][index + 1];
        }
    }
    return undefined;
}

/** The string literal whose text holds `position`, past its opening quote. */
function literalAt(
    sourceFile: ts.SourceFile,
    position: number,
): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | undefined {
    const visit = (
        node: ts.Node,
    ): ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | undefined => {
        if (position <= node.getStart(sourceFile) || position > node.getEnd()) {
            return undefined;
        }
        if (
            ts.isStringLiteral(node) ||
            ts.isNoSubstitutionTemplateLiteral(node)
        ) {
            return node;
        }
        return ts.forEachChild(node, visit);
    };
    return ts.forEachChild(sourceFile, visit);
}
