/**
 * Reads the parts of a TypeScript function declaration that docs show:
 * `$swing(ratio: number, config?: { grid?: number }): GrooveTemplate` gives
 * its name, each param's name, type and optionality, and its return type.
 * Each type is split into the members of its union, so overloads can be
 * merged member by member.
 */
import {
    isIdentifier,
    isNode,
    parseShoreline,
    type ShorelineNode,
} from '@shoreline/lang';

export interface DeclaredParam {
    name: string;
    /** The members of the param's type union, one for a plain type. */
    types: string[];
    optional: boolean;
    rest: boolean;
}

export interface ParsedDeclaration {
    name: string;
    params: DeclaredParam[];
    returns: string[];
}

interface ParsedFn {
    source: string;
    name: string;
    typeParameters: ShorelineNode[];
    params: ShorelineNode[];
    returnType: ShorelineNode;
}

function parse(declaration: string): ParsedFn {
    const source = `declare function ${declaration};`;
    const parsed = parseShoreline(source, { recover: false });
    const [fn] = parsed.program.body;
    if (
        !fn ||
        (fn.type !== 'TSDeclareFunction' &&
            fn.type !== 'FunctionDeclaration') ||
        !isIdentifier(fn.id)
    ) {
        throw new Error(`Not a function declaration: ${declaration}`);
    }
    const returnAnnot = (fn.returnType ?? fn.typeAnnotation) as
        ShorelineNode | undefined;
    const returnType =
        returnAnnot && isNode(returnAnnot.typeAnnotation)
            ? returnAnnot.typeAnnotation
            : null;
    if (!returnType) {
        throw new Error(`Not a function declaration: ${declaration}`);
    }
    const rawParams = (fn.params ?? fn.parameters ?? []) as ShorelineNode[];
    const tpContainer = fn.typeParameters as ShorelineNode | undefined;
    const typeParameters =
        tpContainer && Array.isArray(tpContainer.params)
            ? (tpContainer.params as ShorelineNode[])
            : [];
    return {
        name: fn.id.name,
        params: rawParams,
        returnType,
        source,
        typeParameters,
    };
}

export function parseDeclaration(declaration: string): ParsedDeclaration {
    const { source, name, typeParameters, params, returnType } =
        parse(declaration);
    const slice = (node: ShorelineNode) => source.slice(node.start, node.end);

    const constraints = new Map<string, string>();
    for (const tp of typeParameters) {
        const tpName =
            typeof tp.name === 'string'
                ? tp.name
                : isIdentifier(tp.name)
                  ? tp.name.name
                  : null;
        if (tpName) {
            constraints.set(
                tpName,
                isNode(tp.constraint) ? slice(tp.constraint) : 'unknown',
            );
        }
    }

    const members = (node: ShorelineNode | null | undefined): string[] => {
        const list =
            node && node.type === 'TSUnionType' && Array.isArray(node.types)
                ? (node.types as ShorelineNode[])
                : [node];
        return list.map((t) =>
            (t ? slice(t) : 'unknown').replace(
                /\b\w+\b/g,
                (word) => constraints.get(word) ?? word,
            ),
        );
    };

    return {
        name,
        params: params.map((p) => {
            const rest = p.type === 'RestElement';
            const inner = rest && isNode(p.argument) ? p.argument : p;
            const optional = Boolean(p.optional || inner.optional);
            const annot = (p.typeAnnotation ?? inner.typeAnnotation) as
                ShorelineNode | undefined;
            const typeNode =
                annot && isNode(annot.typeAnnotation)
                    ? annot.typeAnnotation
                    : undefined;
            const paramName = isIdentifier(inner) ? inner.name : slice(inner);
            return {
                name: paramName,
                optional,
                rest,
                types: members(typeNode),
            };
        }),
        returns: members(returnType),
    };
}

/**
 * `declaration` as a chain method returning `returns`: `$delay(input: X,
 * time: Y): Z` is `delay(time: Y): Plain` for `returns` `Plain`, the receiver
 * standing in for the first param.
 */
export function chainDeclaration(declaration: string, returns: string): string {
    const { source, name, typeParameters, params } = parse(declaration);
    const slice = (node: ShorelineNode) => source.slice(node.start, node.end);
    const tpText =
        typeParameters.length > 0
            ? `<${typeParameters.map(slice).join(', ')}>`
            : '';
    const paramText = params.slice(1).map(slice).join(', ');
    return `${name.replace(/^\$/, '')}${tpText}(${paramText}): ${returns}`;
}

/** The union of every member of `unions`, each once. */
export function unionOf(unions: string[][]): string {
    return [...new Set(unions.flat())].join(' | ');
}
