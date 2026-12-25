import type {
    EntityName,
    Expression,
    InterfaceDeclaration,
    Node,
    SourceFile,
    TypeNode,
} from 'typescript-7/ast';
import {
    getJSDocCommentsAndTags,
    getJSDocTags,
    getTextOfJSDocComment,
} from 'typescript-7/ast';
import {
    isExpressionWithTypeArguments,
    isIdentifier,
    isInterfaceDeclaration,
    isIntersectionTypeNode,
    isJSDoc,
    isJSDocParameterTag,
    isParenthesizedTypeNode,
    isPrivateIdentifier,
    isPropertyAccessExpression,
    isStringLiteral,
    isTypeAliasDeclaration,
    isUnionTypeNode,
} from 'typescript-7/ast/is';
import { walkRemote } from '../remoteWalk';

/** Types a module gives its outputs, whose members are no options. */
export const OUTPUT_TYPES: ReadonlySet<string> = new Set([
    'Collection',
    'CollectionWithRange',
]);

/** The DSL lib's named types. */
export interface LibDeclarations {
    /** Those without type parameters. */
    aliases: ReadonlyMap<string, TypeNode>;
    interfaces: ReadonlyMap<string, InterfaceDeclaration[]>;
}

export function push<T>(map: Map<string, T[]>, key: string, value: T): void {
    const list = map.get(key);
    if (list) {
        list.push(value);
    } else {
        map.set(key, [value]);
    }
}

export function libDeclarations(file: SourceFile): LibDeclarations {
    const aliases = new Map<string, TypeNode>();
    const interfaces = new Map<string, InterfaceDeclaration[]>();
    walkRemote(file, (node) => {
        if (isTypeAliasDeclaration(node)) {
            if (!node.typeParameters) {
                aliases.set(node.name.text, node.type);
            }
        } else if (isInterfaceDeclaration(node)) {
            push(interfaces, node.name.text, node);
        }
    });
    return { aliases, interfaces };
}

export function entityText(name: EntityName): string {
    return isIdentifier(name)
        ? name.text
        : `${entityText(name.left)}.${name.right.text}`;
}

function expressionText(expr: Expression): string {
    if (isIdentifier(expr)) {
        return expr.text;
    }
    return isPropertyAccessExpression(expr)
        ? `${expressionText(expr.expression)}.${expr.name.text}`
        : '';
}

/** The names a declaration extends. */
function heritageNames(decl: InterfaceDeclaration): string[] {
    return (decl.heritageClauses ?? []).flatMap((clause) =>
        clause.types.map((type) =>
            isExpressionWithTypeArguments(type)
                ? expressionText(type.expression)
                : entityText(type.typeName),
        ),
    );
}

/** Each declaration of interface `name` and of those it extends, own first. */
export function declarationsOf(
    lib: LibDeclarations,
    name: string,
    seen = new Set<string>(),
): InterfaceDeclaration[] {
    if (OUTPUT_TYPES.has(name) || seen.has(name)) {
        return [];
    }
    seen.add(name);
    return (lib.interfaces.get(name) ?? []).flatMap((declaration) => [
        declaration,
        ...heritageNames(declaration).flatMap((base) =>
            declarationsOf(lib, base, seen),
        ),
    ]);
}

/** The types that `type` is a union or an intersection of, or `type` itself. */
export function typeParts(type: TypeNode): TypeNode[] {
    if (isParenthesizedTypeNode(type)) {
        return typeParts(type.type);
    }
    return isUnionTypeNode(type) || isIntersectionTypeNode(type)
        ? type.types.flatMap(typeParts)
        : [type];
}

export function memberName(name: Node | undefined): string | null {
    return name &&
        (isIdentifier(name) ||
            isStringLiteral(name) ||
            isPrivateIdentifier(name))
        ? name.text
        : null;
}

/** The doc comment on `node`, without its tags. */
export function jsDocText(node: Node): string {
    return getJSDocCommentsAndTags(node)
        .map((doc) =>
            isJSDoc(doc) ? (getTextOfJSDocComment(doc.comment) ?? '') : '',
        )
        .join(' ');
}

/** `@param` text by parameter name, `config.zoom` for a member. */
export function paramDocTexts(decl: Node): Map<string, string> {
    const docs = new Map<string, string>();
    for (const tag of getJSDocTags(decl)) {
        if (isJSDocParameterTag(tag)) {
            docs.set(
                entityText(tag.name),
                getTextOfJSDocComment(tag.comment) ?? '',
            );
        }
    }
    return docs;
}
