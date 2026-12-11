import {
    isIdentifier,
    type Identifier,
    type ShorelineNode,
    type SourceSpan,
} from './ast';
import { isFunction, writtenNameEnd, writtenType } from './nodeQueries';
import type { ScopeIndex } from './scope';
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

/** Globals that run code later, or wait for it. */
const DEFERRING_GLOBALS: ReadonlyMap<string, string> = new Map(
    [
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
    ]
        .map((name): [string, string] => [
            name,
            `${unsupported(name)} ${PLAY_OVER_TIME}`,
        ])
        .concat(
            ['Awaited', 'Promise', 'PromiseLike'].map((name) => [
                name,
                unsupported(name),
            ]),
        ),
);

/** Members of globals that wait for something, by the global that holds them. */
const DEFERRING_MEMBERS: ReadonlyMap<
    string,
    ReadonlyMap<string, string>
> = new Map([
    ['Array', new Map([['fromAsync', unsupported('Array.fromAsync')]])],
    ['globalThis', DEFERRING_GLOBALS],
]);

/** What holds a method, whose `async` is written before its function. */
const METHOD_TYPES = new Set(['MethodDefinition', 'Property']);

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
        default:
            return null;
    }
}

/** The error for `node`, if it waits for something or runs code later. */
export function deferredError(
    node: ShorelineNode,
    parent: ShorelineNode | null,
    scopes: ScopeIndex,
    source: string,
): PlacedError | null {
    if (isFunction(node)) {
        if (!node.async) {
            return null;
        }
        const from = parent && METHOD_TYPES.has(parent.type) ? parent : node;
        return keyword(from, 'async', ASYNC_MESSAGE, source);
    }
    const [name, names] = isIdentifier(node)
        ? scopes.meaningOf(node) !== null && scopes.resolve(node) === null
            ? [node, DEFERRING_GLOBALS]
            : []
        : node.type === 'MemberExpression' &&
            !node.computed &&
            isIdentifier(node.object) &&
            scopes.resolve(node.object) === null &&
            isIdentifier(node.property)
          ? [node.property, DEFERRING_MEMBERS.get(node.object.name)]
          : [];
    const message = name && names?.get(name.name);
    return message
        ? {
              end: writtenNameEnd(source, name.start),
              message,
              start: name.start,
          }
        : null;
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
