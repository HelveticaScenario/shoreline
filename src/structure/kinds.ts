/** What may stand in a slot of the tree. */
export type Sort =
    | 'item'
    | 'statement'
    | 'expr'
    | 'body'
    | 'step'
    | 'arg'
    | 'member'
    | 'param'
    | 'field'
    | 'part';

export type Kind = keyof typeof KINDS;

/**
 * `one` slots hold a single node and are a hole while empty; `maybe` slots
 * may stay empty; `many` slots hold any number, in order.
 */
export type Arity = 'one' | 'maybe' | 'many';

interface SlotSpec {
    readonly arity: Arity;
    readonly sort: Sort;
}

interface KindSpec {
    readonly sorts: readonly Sort[];
    /** Whether `value` is one the kind can hold; absent when it holds none. */
    readonly value?: (value: string) => boolean;
    readonly slots: Readonly<Record<string, SlotSpec>>;
}

const IDENTIFIER = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u;
const LITERAL_NAMES = new Set(['true', 'false', 'null', 'undefined', 'this']);
/** Words that a line can start with and that do not change what it means. */
export const STATEMENT_WORDS = new Set(['const', 'let', 'return', 'var']);
/** Names a patch can use and the JavaScript it compiles to cannot. */
export const RESERVED = new Set(
    (
        'arguments await break case catch class const continue debugger ' +
        'default delete do else enum eval export extends finally for function ' +
        'if implements import in instanceof interface let new package private ' +
        'protected public return static super switch throw try typeof var ' +
        'void while with yield'
    ).split(' '),
);

const isWord = (v: string) => IDENTIFIER.test(v);
const isReference = (v: string) => isWord(v) && v !== '_';
/** A name a declaration or parameter can take. */
const isBindable = (v: string) => isWord(v) && !LITERAL_NAMES.has(v);
const isDeclarable = (v: string) =>
    isBindable(v) && v !== '_' && !STATEMENT_WORDS.has(v);
const isStepName = (v: string) => isWord(v) && v !== '_';
const isNumber = (v: string) =>
    /^(?:0x[\da-f]+|(?:(?:0|[1-9]\d*)(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)$/i.test(
        v,
    );
/** An escape JavaScript reads, after its backslash. */
const ESCAPE = String.raw`(?:x[\da-fA-F]{2}|u[\da-fA-F]{4}|u\{(?:10|[\da-fA-F])?[\da-fA-F]{1,4}\}|0(?!\d)|[^\dxu])`;
const BAD_ESCAPE = new RegExp(String.raw`\\(?!${ESCAPE})|(\\[\s\S])`, 'g');
const quotes = (quote: string) =>
    new RegExp(
        String.raw`^${quote}(?:[^${quote}\\\n\r]|\\(?![\n\r])${ESCAPE})*${quote}$`,
    );
const SINGLE = quotes("'");
const DOUBLE = quotes('"');
const CHUNK = new RegExp(
    String.raw`^(?:[^\`\\$]|\\${ESCAPE}|\$(?!\{))*$`.replace('\\`', '`'),
);

/** Text with the backslash of each escape JavaScript refuses doubled. */
export const withSafeEscapes = (text: string) =>
    text.replace(BAD_ESCAPE, (_, good?: string) => good ?? '\\\\');

const isQuoted = (v: string) =>
    SINGLE.test(v) || DOUBLE.test(v) || isTemplateText(v, '');
const isTemplateText = (v: string, tag: string) =>
    v.length >= tag.length + 2 &&
    v.startsWith(`${tag}\``) &&
    v.endsWith('`') &&
    isChunk(v.slice(tag.length + 1, -1));
/** Text between backticks that neither ends them nor starts an insertion. */
const isChunk = (v: string) => CHUNK.test(v);
const isNote = (v: string) =>
    /^\/\/[^\n\r]*$/.test(v) || /^\/\*(?:(?!\*\/)[\s\S])*\*\/$/.test(v);

export const BINARY_PRECEDENCE: Readonly<Record<string, number>> = {
    '!=': 7,
    '!==': 7,
    '%': 11,
    '&&': 4,
    '*': 11,
    '**': 12,
    '+': 10,
    '-': 10,
    '/': 11,
    '<': 8,
    '<=': 8,
    '==': 7,
    '===': 7,
    '>': 8,
    '>=': 8,
    '??': 3,
    '||': 3,
};

const one = (sort: Sort): SlotSpec => ({ arity: 'one', sort });
const many = (sort: Sort): SlotSpec => ({ arity: 'many', sort });
const maybe = (sort: Sort): SlotSpec => ({ arity: 'maybe', sort });
const EXPR: readonly Sort[] = ['expr', 'body'];

const spec = <T extends Record<string, KindSpec>>(kinds: T) => kinds;

/** Every kind of node, the values it can hold and the slots it has. */
export const KINDS = spec({
    arg: { slots: { body: one('expr') }, sorts: ['arg'] },
    binary: {
        slots: { left: one('expr'), right: one('expr') },
        sorts: EXPR,
        value: (v) => Object.hasOwn(BINARY_PRECEDENCE, v),
    },
    /** `name := value` */
    bind: { slots: { body: one('expr') }, sorts: EXPR, value: isDeclarable },
    /** `{ … }` as a function's body; its last line is its result. */
    block: { slots: { items: many('statement') }, sorts: ['body'] },
    /** A step that calls what comes before it: the `(…)` of `$saw(…)`. */
    call: { slots: { args: many('arg') }, sorts: ['step'] },
    /** A value and the steps chained onto it. */
    chain: {
        slots: { head: one('expr'), steps: many('step') },
        sorts: EXPR,
    },
    chunk: { slots: {}, sorts: ['part'], value: isChunk },
    cond: {
        slots: { else: one('expr'), test: one('expr'), then: one('expr') },
        sorts: EXPR,
    },
    /**
     * A line kept as it is written, as the tree has no place for what is in it.
     * It holds the names it declares and every name it could be using.
     */
    code: {
        slots: { declares: many('field'), uses: many('expr') },
        sorts: ['item'],
        value: (v) => v.trim() !== '',
    },
    /** `name = value`; a lambda value makes it `name(params) = value`. */
    decl: {
        slots: { body: one('expr') },
        sorts: ['item', 'statement'],
        value: isDeclarable,
    },
    fill: { slots: { body: one('expr') }, sorts: ['part'] },
    index: { slots: { at: one('expr') }, sorts: ['step'] },
    lambda: {
        slots: { body: one('body'), params: many('param') },
        sorts: EXPR,
    },
    list: { slots: { items: many('arg') }, sorts: EXPR },
    method: {
        slots: { args: many('arg') },
        sorts: ['step'],
        value: isStepName,
    },
    name: { slots: {}, sorts: EXPR, value: isReference },
    note: {
        slots: {},
        sorts: ['item', 'statement', 'step', 'arg', 'member'],
        value: isNote,
    },
    num: { slots: {}, sorts: EXPR, value: isNumber },
    option: {
        slots: { body: one('expr') },
        sorts: ['member'],
        value: (v) =>
            isStepName(v) ||
            /^(?:0|[1-9]\d*)$/.test(v) ||
            (isQuoted(v) && !v.startsWith('`')),
    },
    options: { slots: { items: many('member') }, sorts: EXPR },
    param: {
        slots: { default: maybe('expr') },
        sorts: ['param', 'field'],
        value: isBindable,
    },
    patch: { slots: { items: many('item') }, sorts: [] },
    /** Mini-notation, with its `$` and backticks. */
    pattern: {
        slots: {},
        sorts: EXPR,
        value: (v) => isTemplateText(v, '$'),
    },
    prop: { slots: {}, sorts: ['step'], value: isStepName },
    /** A line that is only an expression. */
    run: { slots: { body: one('expr') }, sorts: ['item', 'statement'] },
    spread: { slots: { body: one('expr') }, sorts: ['arg', 'member'] },
    /** Text, with its quotes. */
    str: { slots: {}, sorts: EXPR, value: isQuoted },
    /** Backticked text with insertions; its value is the tag, `$` or nothing. */
    template: {
        slots: { parts: many('part') },
        sorts: EXPR,
        value: (v) => v === '' || v === '$',
    },
    track: {
        slots: { body: one('expr') },
        sorts: ['item'],
        value: isDeclarable,
    },
    unary: {
        slots: { body: one('expr') },
        sorts: EXPR,
        value: (v) => v === '-' || v === '+' || v === '!',
    },
    /** `{ a, b }` as a parameter. */
    unpack: {
        slots: { default: maybe('expr'), items: many('field') },
        sorts: ['param'],
    },
});

/** `KINDS` read by a kind that is only known at run time. */
export const specOf = (kind: Kind): KindSpec => KINDS[kind];

export function fits(kind: Kind, sort: Sort): boolean {
    return specOf(kind).sorts.includes(sort);
}

/** Whether `kind` can hold `value`. */
export function holds(kind: Kind, value: string | undefined): boolean {
    const isValid = specOf(kind).value;
    return isValid ? value !== undefined && isValid(value) : true;
}

/** Whether a node of `kind` can be switched off: one of many that is code. */
export function canSwitchOff(kind: Kind): boolean {
    return (
        kind !== 'note' &&
        specOf(kind).sorts.some((sort) =>
            ['item', 'statement', 'step', 'arg', 'member'].includes(sort),
        )
    );
}
