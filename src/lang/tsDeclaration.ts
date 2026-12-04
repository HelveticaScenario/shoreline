/**
 * Reads the parts of a TypeScript function declaration that docs show:
 * `$swing(ratio: number, config?: { grid?: number }): GrooveTemplate` gives
 * its name, each param's name, type and optionality, and its return type.
 * Each type is split into the members of its union, so overloads can be
 * merged member by member.
 */
import { isIdentifier, type ShorelineNode, type TSTypeParameter } from './ast';
import { writtenType } from './nodeQueries';
import { parseShoreline } from './parser';

interface DeclaredParam {
    name: string;
    /** The members of the param's type union, one for a plain type. */
    types: string[];
    optional: boolean;
    rest: boolean;
}

interface ParsedDeclaration {
    name: string;
    params: DeclaredParam[];
    returns: string[];
}

interface ParsedFn {
    source: string;
    name: string;
    typeParameters: TSTypeParameter[];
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
        !fn.id
    ) {
        throw new Error(`Not a function declaration: ${declaration}`);
    }
    const returnType = writtenType(fn.returnType);
    if (!returnType) {
        throw new Error(`Not a function declaration: ${declaration}`);
    }
    return {
        name: fn.id.name,
        params: fn.params,
        returnType,
        source,
        typeParameters:
            fn.typeParameters?.type === 'TSTypeParameterDeclaration'
                ? fn.typeParameters.params
                : [],
    };
}

export function parseDeclaration(declaration: string): ParsedDeclaration {
    const { source, name, typeParameters, params, returnType } =
        parse(declaration);
    const slice = (node: ShorelineNode) => source.slice(node.start, node.end);

    const constraints = new Map<string, string>();
    for (const tp of typeParameters) {
        constraints.set(
            tp.name,
            tp.constraint ? slice(tp.constraint) : 'unknown',
        );
    }

    const members = (node: ShorelineNode | null): string[] => {
        const list = node?.type === 'TSUnionType' ? node.types : [node];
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
            const inner = rest ? p.argument : p;
            return {
                name: isIdentifier(inner) ? inner.name : slice(inner),
                optional: 'optional' in p && p.optional === true,
                rest,
                types: members(
                    'typeAnnotation' in p
                        ? writtenType(p.typeAnnotation)
                        : null,
                ),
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
