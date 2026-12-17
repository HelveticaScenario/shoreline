import type { ModuleSchema } from '@modular/core';
import type { Schema, Schemas } from '../../../shared/dsl/schemaTypeResolver';
import { qualifiedMultiOutputInterfaceName } from '../../../shared/dsl/libTypeNames';
import type { FunctionDoc } from '../../../shared/dsl/referenceDocs';
import { chainDeclaration, parseDeclaration } from '@shoreline/lang';
import { jsDocComment } from '../jsDoc';
import { ModuleTree, moduleTree } from '../moduleTree';
import {
    chainMethodName,
    processModuleSchema,
    qualifiesForChain,
} from '../paramsSchema';
import { functionJsDoc } from './functionDeclarations';
import { declared, documented, page, type LibText } from './libText';
import {
    buildSignature,
    declaredRangeArgs,
    getFactoryReturnType,
    rangedArgs,
    rangedParams,
} from './moduleSignatures';

/**
 * The chain method of `moduleSchema` on a ranged collection: an overload
 * keeping the range when its arguments allow, then the general one where
 * other arguments reach it. `null` for a module without one.
 */
function renderRangedChainMethod(
    moduleSchema: Schema,
    indent: string,
    allowId = true,
): string[] | null {
    const tagged = rangedParams(moduleSchema);
    if (!tagged) {
        return null;
    }
    const { args, doc } = chainSignature(moduleSchema, indent, allowId);
    const ranged = rangedArgs(moduleSchema, args, tagged, null);
    const lines = [
        ...doc,
        `${indent}${chainMethodName(moduleSchema.name)}(${ranged.join(', ')}): CollectionWithRange;`,
    ];
    // The ranged overload already covers a declared range while the receiver
    // is the declaring module's only tagged param, as for `$clamp`.
    if (ranged.some((arg, i) => arg !== args[i])) {
        lines.push(...renderChainMethod(moduleSchema, indent, false, allowId));
    }
    return lines;
}

/** The lines a chain method's docs open with, before its module's own. */
function chainLead(name: string): string[] {
    return [
        `Chain through \`${name}\` with this signal as its first`,
        `argument. Equivalent to \`${name}(this, ...)\`.`,
        '',
    ];
}

/**
 * The args and doc comment of `moduleSchema`'s chain method: the module's
 * factory without its first positional, which the receiver supplies, and the
 * module's docs, like the factory.
 */
function chainSignature(
    moduleSchema: Schema,
    indent: string,
    allowId = true,
): { args: string[]; doc: string[] } {
    const { args, docLines } = buildSignature(moduleSchema, {
        allowId,
        positionalStart: 1,
        leadDocLines: chainLead(moduleSchema.name),
    });
    return {
        args,
        doc: jsDocComment(docLines, indent),
    };
}

/**
 * Render the chain method of `moduleSchema`, with the overload for a range
 * it declares first unless `withDeclared` is false. Its result is the
 * factory's.
 *
 * Only called on schemas passing `qualifiesForChain`, which guarantees
 * `chainMethodName` yields a valid TS identifier for the interface member.
 */
function renderChainMethod(
    moduleSchema: Schema,
    indent: string,
    withDeclared = true,
    allowId = true,
): string[] {
    const methodName = chainMethodName(moduleSchema.name);
    const { args, doc } = chainSignature(moduleSchema, indent, allowId);
    // The chain interfaces sit outside the module's namespace, so a
    // multi-output interface is named in full.
    const returnType =
        (moduleSchema.outputs ?? []).length > 1
            ? qualifiedMultiOutputInterfaceName(moduleSchema)
            : getFactoryReturnType(moduleSchema);
    const lines: string[] = [];
    const declaring = declaredRangeArgs(moduleSchema, args);
    if (declaring && withDeclared) {
        lines.push(
            ...doc,
            `${indent}${methodName}(${declaring.join(', ')}): CollectionWithRange;`,
        );
    }
    lines.push(
        ...doc,
        `${indent}${methodName}(${args.join(', ')}): ${returnType};`,
    );
    return lines;
}

/** The modules right in `tree`. */
const leaves = (tree: ModuleTree<Schema>): Schema[] =>
    [...tree.values()].flatMap((entry) =>
        entry instanceof ModuleTree ? [] : [entry],
    );

interface ChainNamespace {
    /** Its dotted name with the `$`, empty for the top. */
    name: string;
    tree: ModuleTree<Schema>;
}

/** The namespaces right in `parent`, by name. */
const namespaces = (parent: ChainNamespace): ChainNamespace[] =>
    [...parent.tree]
        .flatMap(([segment, tree]) =>
            tree instanceof ModuleTree
                ? {
                      name: `${parent.name || '$'}${parent.name && '.'}${segment}`,
                      tree,
                  }
                : [],
        )
        .toSorted((a, b) => (a.name < b.name ? -1 : 1));

const pascal = (s: string): string =>
    s
        .split(/[^a-zA-Z0-9]/)
        .filter(Boolean)
        .map((w) => w[0].toUpperCase() + w.slice(1))
        .join('');

/** `ModuleChainMi` for the chain methods of `$mi`. */
const chainInterfaceName = ({ name }: ChainNamespace): string =>
    `ModuleChain${pascal(name)}`;

/** The chain interface's head, methods and namespaces, without its `}`. */
function renderChainInterface(
    namespace: ChainNamespace,
    allowId = true,
): LibText[] {
    const name = chainInterfaceName(namespace);
    return [
        `interface ${name} {`,
        ...leaves(namespace.tree).map((s) =>
            documented(
                `${name}.${chainMethodName(s.name)}`,
                page('module', s.name),
                ...renderChainMethod(s, '  ', true, allowId),
            ),
        ),
        ...namespaces(namespace).map((child) => {
            const segment = chainMethodName(child.name);
            return documented(
                `${name}.${segment}`,
                page('namespace', child.name),
                `  readonly ${segment}: ${chainInterfaceName(child)};`,
            );
        }),
    ];
}

/** A sub-interface for every namespace, so `.mi.chorus` yields `ModuleChainMi { chorus(...) }`. */
function renderNamespaceInterfaces(
    namespace: ChainNamespace,
    allowId = true,
): LibText[] {
    return [
        ...namespaces(namespace).flatMap((child) =>
            renderNamespaceInterfaces(child, allowId),
        ),
        '',
        documented(
            chainInterfaceName(namespace),
            page('namespace', namespace.name),
            `/** The \`${namespace.name}\` modules as chain methods. */`,
            ...renderChainInterface(namespace, allowId),
            '}',
        ),
    ];
}

/** The chain methods of the modules the DSL builds from others. */
function renderBuiltChainMethods(builtModules: FunctionDoc[]): LibText[] {
    return builtModules
        .filter((m) => m.chainable)
        .flatMap((fn) =>
            fn.declarations.map((declaration) => {
                const { name } = parseDeclaration(declaration);
                return documented(
                    `ModuleChain.${name.slice(1)}`,
                    page('module', name),
                    ...functionJsDoc(fn, declaration, {
                        from: 1,
                        indent: '  ',
                        lead: chainLead(name),
                    }),
                    `  ${chainDeclaration(declaration, 'Collection')};`,
                );
            }),
        );
}

/**
 * The chain methods of `schemas` and `builtModules`. The qualifying set
 * matches the runtime's exactly: both apply `qualifiesForChain` to the same
 * schemas.
 */
export function chainDeclarations(
    schemas: Schemas,
    builtModules: FunctionDoc[],
    allowId = true,
): LibText[] {
    const tree = moduleTree(
        schemas
            .filter((s) =>
                qualifiesForChain(
                    processModuleSchema(s as unknown as ModuleSchema),
                ),
            )
            .map((s) => [s.name.slice(1), s]),
    );
    const root = { name: '', tree };
    return [
        ...namespaces(root).flatMap((ns) =>
            renderNamespaceInterfaces(ns, allowId),
        ),
        '',
        declared(
            'ModuleChain',
            ...jsDocComment([
                'The chain methods of a collection: every module whose first',
                'argument is a {@link Poly<Signal>}, with the receiver as that argument.',
                "@example tone: $sine(0).lpf('100hz')  // ≡ $lpf($sine(0), '100hz')",
            ]),
            ...renderChainInterface(root, allowId),
            ...renderBuiltChainMethods(builtModules),
            '}',
        ),
        '',
        // Merged into the class, so each overload narrows BaseCollection's method.
        declared(
            'RangedCollection',
            '/** Chain methods that keep a ranged signal ranged. */',
            'interface RangedCollection {',
            ...leaves(tree).flatMap((s) => {
                const overloads = renderRangedChainMethod(s, '  ', allowId);
                return overloads
                    ? [
                          documented(
                              `RangedCollection.${chainMethodName(s.name)}`,
                              page('module', s.name),
                              ...overloads,
                          ),
                      ]
                    : [];
            }),
            '}',
        ),
    ];
}
