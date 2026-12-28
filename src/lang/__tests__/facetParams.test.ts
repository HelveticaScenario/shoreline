import schemas from '@modular/core/schemas.json';
import { expect, test } from 'vitest';
import { buildDeclarations } from '../../main/dsl/typescriptLibGen';
import {
    type CallReceiver,
    canLeaveOut,
    createFacetParamResolver,
    MODULE_GROUPS,
    takesOptions,
} from '../facets/params';
import { parseShoreline } from '../index';
import { walkAst } from '../walk';

interface Node {
    type: string;
    argument?: Node;
    id?: Node;
    key?: Node;
    name?: string;
    optional?: boolean;
    parameters?: Node[];
    params?: Node[];
    typeAnnotation?: Node;
    typeName?: Node;
    value?: Node;
}

/** What JavaScript has, which the DSL's names say nothing of. */
const JAVASCRIPT = new Set(['Console']);

/**
 * The parameter lists of every function and method that the library declares,
 * each less a rest parameter, by what it is called on and its name.
 */
function declaredParams(): Map<string, Set<string>> {
    const found = new Map<string, Set<string>>();
    for (const { at, params } of declarations()) {
        const names = params.map(({ name }) => name).join(', ');
        found.set(at, (found.get(at) ?? new Set()).add(names));
    }
    return found;
}

/** Every function and method that the library declares, and its parameters. */
function declarations(): { at: string; params: Node[] }[] {
    const { libSource } = buildDeclarations(schemas as never);
    const { program } = parseShoreline(libSource, {
        cache: false,
        recover: false,
    });
    const found: { at: string; params: Node[] }[] = [];
    walkAst(program, (node, _parent, _key, path) => {
        const { id, key, params, parameters, type, typeAnnotation, value } =
            node as unknown as Node;
        const isFunction =
            type === 'TSDeclareFunction' || type === 'FunctionDeclaration';
        const functionType = typeAnnotation?.typeAnnotation;
        const list = isFunction
            ? params
            : type === 'TSMethodSignature'
              ? (parameters ?? params)
              : type === 'MethodDefinition'
                ? value?.params
                : type === 'TSPropertySignature' &&
                    functionType?.type === 'TSFunctionType'
                  ? (functionType.parameters ?? functionType.params)
                  : undefined;
        const own = (isFunction ? id : key)?.name;
        const owners = path
            .map(({ node: outer }) => (outer as unknown as Node).id?.name)
            .filter((name) => name !== undefined && name !== 'global');
        if (!list || !own || owners.some((name) => JAVASCRIPT.has(name!))) {
            return;
        }
        const named = list.filter(
            ({ name: param, type: kind }) =>
                kind !== 'RestElement' && param !== 'this',
        );
        // `$mi` has functions and classes, and `ModuleChainMi` the methods of
        // `sig.mi`.
        const owner = owners.at(-1) ?? '';
        const isGlobal =
            isFunction ||
            (owners[0]?.startsWith('$') &&
                !path.some(({ node: { type: outer } }) =>
                    /^(Class|TSInterface)Declaration$/.test(outer),
                ));
        const on: CallReceiver = isGlobal
            ? 'none'
            : owner === 'VideoSignal'
              ? 'video'
              : 'signal';
        const chained = owner.match(/^ModuleChain(\w+)$/)?.[1].toLowerCase();
        const prefix = isGlobal ? owners : chained ? [chained] : [];
        const name = [...prefix, own].join('.');
        const at = `${on} ${name.replace(/^\$/, '') || '$'}`;
        found.push({ at, params: named });
        return false;
    });
    return found;
}

test('names the parameters of every function and method as one of its declarations does', () => {
    const paramsOf = createFacetParamResolver(schemas as never);
    const declared = declaredParams();
    expect(declared.size).toBeGreaterThan(400);
    const unnamed = [...declared].flatMap(([at, lists]) => {
        const [on, name] = at.split(' ') as [CallReceiver, string];
        const names = paramsOf(name, on)?.join(', ') ?? '';
        return lists.has(names)
            ? []
            : [`${at}: ${[...lists].join(' | ')} not ${names}`];
    });
    expect(unnamed).toEqual([]);

    // `$buffer` takes a signal but gives none, so it is no method of one.
    const undeclared = schemas
        .map(({ name }) => name.slice(1))
        .filter((name) => paramsOf(name, 'signal'))
        .filter((name) => !declared.has(`signal ${name}`));
    expect(undeclared).toEqual(['buffer']);
});

test('knows every group of modules', () => {
    const groups = schemas
        .filter(({ name }) => name.includes('.'))
        .map(({ name }) => name.slice(1).split('.')[0]);
    expect(MODULE_GROUPS).toEqual(new Set(groups));
});

test('knows every parameter that takes options by its name', () => {
    const isOptions = ({ typeAnnotation }: Node) => {
        const declared = typeAnnotation?.typeAnnotation;
        return (
            declared?.type === 'TSTypeLiteral' ||
            /(Config|Options|Params)$/.test(declared?.typeName?.name ?? '')
        );
    };
    const names = declarations().flatMap(({ params }) =>
        params.filter(isOptions).map(({ name }) => name!),
    );
    const others = names.filter((name) => !takesOptions([name], 0));
    // A groove's template is nothing without its `timing`.
    expect(new Set(others)).toEqual(new Set(['template']));
    expect(names).toContain('params');
});

test('knows which calls need some of their options', () => {
    const calls = Map.groupBy(declarations(), ({ at }) => at);
    const isOptions = ({ name }: Node) => takesOptions([name!], 0);
    const needing = [...calls].flatMap(([at, all]) => {
        const lists = all.filter(({ params }) => params.some(isOptions));
        const isNeeded = lists.every(({ params }) =>
            params.some((param) => isOptions(param) && !param.optional),
        );
        return lists.length > 0 && isNeeded ? [at.split(/[ .]/).at(-1)!] : [];
    });
    expect(needing).toEqual(['midiCC']);
    expect(['midiCC', 'saw'].map(canLeaveOut)).toEqual([false, true]);
});
