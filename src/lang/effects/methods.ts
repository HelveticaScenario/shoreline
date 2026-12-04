/** Globals whose calls and members give the same plain value every time. */
export const PURE_GLOBALS = new Set([
    'Boolean',
    'Math',
    'Number',
    'String',
    'parseFloat',
    'parseInt',
]);

export const PLAIN_GLOBALS = new Set(['Infinity', 'NaN', 'undefined']);

/** Globals whose functions change nothing they are given. */
export const HARMLESS_GLOBALS = new Set([...PURE_GLOBALS, 'JSON', 'console']);

/** Globals that are the same wherever they are read. */
export const KNOWN_GLOBALS = new Set([
    ...HARMLESS_GLOBALS,
    ...PLAIN_GLOBALS,
    'Array',
    'Object',
]);

/** Functions of globals that only read what they are given. */
export const READING_FUNCTIONS = new Set([
    'Array.from',
    'Array.isArray',
    'Array.of',
    'Object.entries',
    'Object.keys',
    'Object.values',
]);

/** Methods that read what they are called on, and give a plain value. */
export const PLAIN_METHODS = new Set([
    'charAt',
    'charCodeAt',
    'endsWith',
    'every',
    'findIndex',
    'findLastIndex',
    'has',
    'includes',
    'indexOf',
    'join',
    'lastIndexOf',
    'padEnd',
    'padStart',
    'repeat',
    'some',
    'startsWith',
    'substring',
    'toFixed',
    'toLowerCase',
    'toPrecision',
    'toString',
    'toUpperCase',
    'trim',
    'trimEnd',
    'trimStart',
]);

/** Methods that give a list of its own with what is in a list. */
export const COPYING_METHODS = new Set([
    'concat',
    'filter',
    'flat',
    'flatMap',
    'map',
    'slice',
    'toReversed',
    'toSorted',
    'toSpliced',
    'with',
]);

/** Methods that leave what they are called on as it is. */
export const READING_METHODS = new Set([
    ...PLAIN_METHODS,
    ...COPYING_METHODS,
    'at',
    'find',
    'findLast',
    'forEach',
    'get',
    'reduce',
    'reduceRight',
    'split',
]);

/** Functions and methods that call a function they are given, and where. */
export const CALLBACKS: ReadonlyMap<string, number> = new Map([
    ['$delay', 2],
    ['$setEndOfChainCb', 0],
    ['$super', 1],
    ['delay', 1],
    ['every', 0],
    ['filter', 0],
    ['find', 0],
    ['findIndex', 0],
    ['findLast', 0],
    ['findLastIndex', 0],
    ['flatMap', 0],
    ['forEach', 0],
    ['from', 1],
    ['map', 0],
    ['pipe', 0],
    ['pipeMix', 0],
    ['reduce', 0],
    ['reduceRight', 0],
    ['replace', 1],
    ['replaceAll', 1],
    ['some', 0],
    ['sort', 0],
    ['super', 0],
    ['toSorted', 0],
]);

/** Methods that give what the function they are given gives, or a list of it. */
export const CALLBACK_RESULTS: ReadonlySet<string> = new Set([
    'flatMap',
    'map',
    'pipe',
    'reduce',
    'reduceRight',
]);

export const LIST_CHANGES = new Set([
    'copyWithin',
    'fill',
    'pop',
    'push',
    'reverse',
    'shift',
    'sort',
    'splice',
    'unshift',
]);

/** Methods that give something which can be read only once. */
export const ITERATOR_METHODS = new Set([
    'entries',
    'keys',
    'matchAll',
    'next',
    'values',
]);
