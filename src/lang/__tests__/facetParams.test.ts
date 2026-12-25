import schemas from '@modular/core/schemas.json';
import { expect, test } from 'vitest';
import { buildDeclarations } from '../../main/dsl/typescriptLibGen';
import { BUILTIN_METHOD_PARAMS } from '../facets/params';
import { parseShoreline } from '../index';
import { walkAst } from '../walk';

type Node = {
    type: string;
    key?: { name?: string };
    params?: Node[];
    parameters?: Node[];
    value?: Node;
    typeAnnotation?: Node;
    typeName?: Node;
    id?: Node;
    name?: string;
};

/**
 * The parameter lists of the function types in `type`, not nested in others,
 * looking one alias deep.
 */
function functionTypesIn(
    type: Node,
    aliases: ReadonlyMap<string, Node> = new Map(),
): Node[][] {
    const lists: Node[][] = [];
    walkAst(type as never, (inner) => {
        const node = inner as Node;
        if (node.type === 'TSFunctionType') {
            lists.push(node.parameters ?? node.params ?? []);
            return false;
        }
        const alias = aliases.get(node.typeName?.name ?? '');
        if (node.type === 'TSTypeReference' && alias) {
            lists.push(...functionTypesIn(alias));
            return false;
        }
    });
    return lists;
}

const namesOf = (params: readonly Node[]): string =>
    params
        .map(({ name }) => name)
        .filter((name) => name !== 'this')
        .join(', ');

/** The parameter names of every declaration of each method of the DSL. */
function declaredMethodParams(): Map<string, Set<string>> {
    const { libSource } = buildDeclarations(schemas as never);
    const { program } = parseShoreline(libSource, {
        cache: false,
        recover: false,
    });
    const aliases = new Map<string, Node>();
    walkAst(program, (node) => {
        const { id, type, typeAnnotation } = node as Node;
        if (type === 'TSTypeAliasDeclaration' && id?.name && typeAnnotation) {
            aliases.set(id.name, typeAnnotation);
        }
    });
    const found = new Map<string, Set<string>>();
    const add = (name: string, params: readonly Node[]) => {
        const lists = found.get(name) ?? new Set();
        lists.add(namesOf(params));
        found.set(name, lists);
    };
    walkAst(program, (node) => {
        const { key, type, value, typeAnnotation } = node as Node;
        const name = key?.name;
        if (!name) {
            return;
        }
        if (type === 'TSMethodSignature') {
            const { params, parameters } = node as Node;
            add(name, parameters ?? params ?? []);
        } else if (type === 'MethodDefinition' && value) {
            add(name, value.params ?? []);
        } else if (type === 'TSPropertySignature' && typeAnnotation) {
            for (const params of functionTypesIn(typeAnnotation, aliases)) {
                add(name, params);
            }
        }
    });
    return found;
}

test("names each chain method's parameters as one of its declarations does", () => {
    const declared = declaredMethodParams();
    for (const [name, params] of Object.entries(BUILTIN_METHOD_PARAMS)) {
        expect([...(declared.get(name) ?? [])], name).toContain(
            params.join(', '),
        );
    }
});
