import {
    isIdentifier,
    type Identifier,
    type Program,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { isFunction, writtenNameEnd, writtenType } from './nodeQueries';
import { oncePer } from './oncePer';
import { buildScopes } from './scope';
import { walkAst } from './walk';
import { isGeneratedValueName } from './spanEmitter';

type PlacedError = SourceSpan & { message: string };

const RETURN_MESSAGE =
    '`return` only works inside a function. To skip tracks, comment them out.';
const unsupported = (name: string) => `Shoreline does not support \`${name}\`.`;
const AWAIT_MESSAGE = unsupported('await');
const ASYNC_MESSAGE = unsupported('async');
const PLAY_OVER_TIME = 'To play something over time, use a pattern.';
const IMPORT_MESSAGE = 'A patch cannot import from other files.';
const IMPORT_META_MESSAGE = 'A patch cannot use `import.meta`.';
const EXPORT_MESSAGE =
    'A patch cannot use `export`, except inside a namespace.';

const EXPORT_TYPES = new Set([
    'ExportAllDeclaration',
    'ExportDefaultDeclaration',
    'ExportNamedDeclaration',
    'TSExportAssignment',
    'TSNamespaceExportDeclaration',
]);

const TIMERS = [
    'cancelAnimationFrame',
    'clearImmediate',
    'clearInterval',
    'clearTimeout',
    'queueMicrotask',
    'requestAnimationFrame',
    'requestIdleCallback',
    'setImmediate',
    'setInterval',
    'setTimeout',
];

/** The globals that run code later or wait for it, with their errors. */
const DEFERRING_GLOBALS: ReadonlyMap<string, string> = new Map([
    ...TIMERS.map((name): [string, string] => [
        name,
        `${unsupported(name)} ${PLAY_OVER_TIME}`,
    ]),
    ...['Awaited', 'Promise', 'PromiseLike'].map((name): [string, string] => [
        name,
        unsupported(name),
    ]),
]);

/** The members of globals that wait for something, by global. */
const DEFERRING_MEMBERS: ReadonlyMap<
    string,
    ReadonlyMap<string, string>
> = new Map([
    ['Array', new Map([['fromAsync', unsupported('Array.fromAsync')]])],
    ['globalThis', DEFERRING_GLOBALS],
]);

/** Every keyword and global name above, which the editor never offers. */
export const UNSUPPORTED_NAMES: ReadonlySet<string> = new Set([
    'async',
    'await',
    ...[...DEFERRING_MEMBERS.values()].flatMap((names) => [...names.keys()]),
]);

/** The names of the types a patch declares, which a value cannot have. */
const declaredTypes = oncePer((program: Program) => {
    const names = new Set<string>();
    walkAst(program, (node) => {
        if (
            node.type === 'TSTypeAliasDeclaration' ||
            node.type === 'TSInterfaceDeclaration'
        ) {
            names.add(node.id.name);
        } else if (node.type === 'TSTypeParameter') {
            names.add(node.name);
        }
    });
    return names;
});

/** Whether the patch declares `name` where `node` is. */
export function declaresName(
    program: Program,
    name: string,
    node: ShorelineNode,
): boolean {
    return (
        buildScopes(program).lookUp(name, node) !== null ||
        declaredTypes(program).has(name)
    );
}

function keyword(
    node: ShorelineNode,
    word: string,
    message: string,
    source: string,
): PlacedError {
    const start = source.indexOf(word, node.start);
    return { end: start + word.length, message, start };
}

/** The error for a statement of the patch's own that exports, if it does. */
export function exportError(
    statement: ShorelineNode,
    source: string,
): PlacedError | null {
    return EXPORT_TYPES.has(statement.type) ||
        (statement.type === 'TSImportEqualsDeclaration' && statement.isExport)
        ? keyword(statement, 'export', EXPORT_MESSAGE, source)
        : null;
}

/** The error for `node`, if it reaches for another file. */
export function importError(
    node: ShorelineNode,
    parent: ShorelineNode | null,
): PlacedError | null {
    const { end, start } = node;
    switch (node.type) {
        case 'ImportDeclaration':
        case 'ImportExpression':
        case 'TSImportType':
            return { end, message: IMPORT_MESSAGE, start };
        case 'ExportAllDeclaration':
        case 'ExportNamedDeclaration':
            return node.source ? { end, message: IMPORT_MESSAGE, start } : null;
        case 'TSImportEqualsDeclaration':
            return node.moduleReference.type === 'TSExternalModuleReference'
                ? { end, message: IMPORT_MESSAGE, start }
                : null;
        case 'MetaProperty':
            return node.meta.name === 'import'
                ? {
                      end:
                          parent?.type === 'MemberExpression' &&
                          parent.object === node
                              ? parent.end
                              : end,
                      message: IMPORT_META_MESSAGE,
                      start,
                  }
                : null;
        default:
            return null;
    }
}

/** The error for `node`, which no function is around, if it needs one. */
export function functionOnlyError(
    node: ShorelineNode,
    source: string,
): PlacedError | null {
    switch (node.type) {
        case 'ReturnStatement':
            return keyword(node, 'return', RETURN_MESSAGE, source);
        default:
            return null;
    }
}

/** The error for the global `node` reads, if a patch cannot use it. */
function globalError(
    node: ShorelineNode,
    program: Program,
    source: string,
): PlacedError | null {
    const [name, holder] =
        isIdentifier(node) && buildScopes(program).meaningOf(node) !== null
            ? [node, null]
            : node.type === 'MemberExpression' &&
                !node.computed &&
                isIdentifier(node.object) &&
                isIdentifier(node.property)
              ? [node.property, node.object]
              : [];
    const names = holder
        ? DEFERRING_MEMBERS.get(holder.name)
        : DEFERRING_GLOBALS;
    const message = name && names?.get(name.name);
    return message && !declaresName(program, (holder ?? name).name, node)
        ? {
              end: writtenNameEnd(source, name.start),
              message,
              start: name.start,
          }
        : null;
}

/** The error for `node`, if it waits for something or runs code later. */
export function deferredError(
    node: ShorelineNode,
    program: Program,
    source: string,
): PlacedError | null {
    switch (node.type) {
        case 'AwaitExpression':
            return keyword(node, 'await', AWAIT_MESSAGE, source);
        case 'ForOfStatement':
            return node.await
                ? keyword(node, 'await', AWAIT_MESSAGE, source)
                : null;
        case 'VariableDeclaration':
            return node.kind === 'await using'
                ? keyword(node, 'await', AWAIT_MESSAGE, source)
                : null;
    }
    if (isFunction(node)) {
        return node.async ? asyncError(node, program, source) : null;
    }
    return globalError(node, program, source);
}

/** The error for the `async` of the function `node`. */
function asyncError(
    node: ShorelineNode,
    program: Program,
    source: string,
): PlacedError {
    const parent = buildScopes(program).parentOf(node);
    const isMethod =
        parent?.type === 'MethodDefinition' ||
        (parent?.type === 'Property' && parent.method);
    if (!isMethod) {
        return keyword(node, 'async', ASYNC_MESSAGE, source);
    }
    // A method's `async` is written between its decorators and its name.
    const start = source.lastIndexOf('async', parent.key.start - 1);
    return { end: start + 'async'.length, message: ASYNC_MESSAGE, start };
}

/** The error for a name that lowered code can declare too, if it is one. */
export function generatedNameError(
    { name, start }: Identifier,
    source: string,
): PlacedError | null {
    return isGeneratedValueName(name)
        ? {
              end: writtenNameEnd(source, start),
              message: `\`${name}\` cannot be declared: Shoreline keeps names that start with \`__sl_\` for itself.`,
              start,
          }
        : null;
}

/** The error for a `name: value` written where a value goes, if `node` is one. */
export function namedValueError(
    node: ShorelineNode,
    source: string,
): PlacedError | null {
    if (node.type !== 'TSTypeCastExpression') {
        return null;
    }
    const type = writtenType(node.typeAnnotation);
    const value = type ? source.slice(type.start, type.end) : 'value';
    // The parser starts this node at its colon.
    const start = node.expression.start;
    const written = source.slice(start, node.end);
    return {
        end: node.end,
        message: `\`${written}\` is not a value. Write \`${value}\`, or \`{ ${written} }\` for an option.`,
        start,
    };
}
