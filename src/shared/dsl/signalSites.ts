/**
 * Finds every place in a patch where a value may be a multi-output module
 * root, and resolves the ones the type checker can name. The editor shows a
 * hint at each site; the runtime's resolution records fill in the sites left
 * unresolved here.
 *
 * Walks a TypeScript parse of the patch, taking the `typescript` namespace as
 * an argument, and asks what it needs of types through `SignalSiteTypes`:
 * main answers from the language server's checker (checkerSession.ts).
 */

import type * as TS from 'typescript';
import { TRACK_CALL } from './lowerPatch';
import {
    argumentSlot,
    arraySlotOf,
    chooseOutput,
    elementSlot,
    MIX_SLOT,
    optionSlot,
    RECEIVER_SLOT,
    type OutputClass,
    type OutputResolutionRecord,
    type ResolvableOutput,
} from './outputResolutionRule';
import type { AssetArguments } from './assetArguments';
import { type Channels, collectionChannels, liftedChannels } from './channels';
import { FIRST_LINE_COLUMN_OFFSET } from './spanTypes';
import { parseTrackLabel } from './trackLabels';

/** What a module call's params are named and which read signals. */
export interface ModuleSiteInfo {
    positional: string[];
    /** Input class of every signal-taking param. */
    inputs: Record<string, OutputClass>;
    /** Whether the module is a chain method of collections. */
    chainable: boolean;
    /** How the module's lanes carry stereo (`ModuleSchema.stereo`). */
    stereo: 'lift' | 'mono' | 'stereo' | 'derived';
    /** The inputs that fold a stereo signal to mono. */
    folds: string[];
    /** The `$buffer` params whose channels the module lifts with, as with an input. */
    buffers: string[];
    /** Outputs that carry one value per lane, mono whatever the module is. */
    monoOutputs: string[];
}

/**
 * What a global gives: its channels, or `collection` for a builder whose
 * lanes are its arguments (`$c`).
 */
export type GlobalChannels = Channels | 'collection';

/**
 * Methods on an output or collection that read it, and the signals among
 * their arguments, as `cv`. Each lists the fields of its options object that
 * read another class.
 */
export type ChainMethods = Readonly<
    Record<string, Readonly<Record<string, OutputClass>>>
>;

/**
 * Chain methods that read no single output of their receiver: `scope` draws
 * the output its receiver is first resolved to elsewhere, and `pianoroll`
 * reads a sequencer whole, its pattern or its pitch and gate.
 */
export const FOLLOWS_RECEIVER: ReadonlySet<string> = new Set([
    'scope',
    'pianoroll',
]);

/**
 * Everything about the DSL the collector and path completion need; plain
 * data, built in main.
 */
export interface SignalSiteTables {
    /** Outputs of each root type, keyed by its qualified type name. */
    roots: Record<string, ResolvableOutput[]>;
    /** Module calls, keyed by dotted call name (`$tr808.kick`). */
    modules: Record<string, ModuleSiteInfo>;
    chainMethods: ChainMethods;
    /** DSL globals that are, or make, signals other than module calls. */
    globals: Record<string, GlobalChannels>;
    /** Qualified type names of values that are always mono, such as patterns. */
    monoTypes: string[];
    /** Members that are mono on a value of each qualified type name. */
    monoMembers: Record<string, string[]>;
    /** The file kind of each positional argument of the calls that take files. */
    assets: AssetArguments;
}

/** One value position in a patch. */
export interface SignalSite {
    /** Call site as V8 reports it for the document: 1-based line and column. */
    line: number;
    column: number;
    /** Matches `OutputResolutionRecord.slot`. */
    slot: string;
    /** Document offsets of the value. Its hint goes at `end`. */
    start: number;
    end: number;
    /**
     * The output the value stands for, or null when only a run can tell;
     * absent when the value is not a module root.
     */
    output?: string | null;
    /**
     * Whether the value reaches an input that folds it to mono while it may
     * be stereo, so `.mono()` belongs after it.
     */
    fold: boolean;
    /**
     * When the value folds because files may be stereo, the module calls
     * playing them: the value is mono when a run finds every one of them mono.
     */
    foldCalls?: FileCall[];
    /**
     * Whether writing `._<name>` or `.mono()` straight after the value
     * applies to it: true of a name, a member or a call, not an array.
     */
    insertable: boolean;
}

/**
 * A module call whose channels depend on a file it plays. `line`/`column`
 * match `ModuleChannelsRecord`; `start`/`end` are the call's document offsets.
 */
export interface FileCall {
    line: number;
    column: number;
    module: string;
    start: number;
    end: number;
}

/** The document column of a runtime record's call site. */
export function recordColumn(record: { line: number; column: number }): number {
    return record.line === 1
        ? record.column - FIRST_LINE_COLUMN_OFFSET
        : record.column;
}

/**
 * The site a runtime record was made at. A record for an element of an array
 * that is not written as a literal belongs to the site of the whole array.
 */
export function siteOfRecord(
    sites: readonly SignalSite[],
    record: Pick<OutputResolutionRecord, 'line' | 'column' | 'slot'>,
): SignalSite | undefined {
    const column = recordColumn(record);
    const atCall = sites.filter(
        (s) => s.line === record.line && s.column === column,
    );
    for (
        let slot: string | undefined = record.slot;
        slot !== undefined;
        slot = arraySlotOf(slot)
    ) {
        const site = atCall.find((s) => s.slot === slot);
        if (site) {
            return site;
        }
    }
    return undefined;
}

/** A module call the channel analysis reads, and the module's name. */
interface FileCallNode {
    module: string;
    node: TS.CallExpression;
}

/** The options of a stereo track that fold: its pan and spread go to `$pan`'s. */
const STEREO_TRACK_FOLDING = ['pan', 'spread'];

/** The helpers that tag a param value into a cartesian signal group. */
const SIGNAL_GROUP_HELPERS = new Set(['$g1', '$g2', '$g3']);

/**
 * `undefined`: not a root. `null`: may be one, unknown until run. Otherwise
 * the output name.
 */
type Resolved = string | null | undefined;

/** What the walk needs to know of a value's type. */
export interface TypeFacts {
    /** `any` or `unknown`: could be anything. */
    unknown: boolean;
    /** A number, string, boolean, `undefined`, `null` or `void`. */
    plain: boolean;
    /** `undefined` or `null`. */
    nullish: boolean;
    /** The qualified name of the type's alias, or else of its symbol. */
    name?: string;
    /** The name of the type's own symbol. */
    symbol?: string;
    /** A union's members. */
    union?: readonly TypeFacts[];
    /** An array's or tuple's element types. */
    elements?: readonly TypeFacts[];
    /** Whether it has a `track` member: an output or collection. */
    output: boolean;
}

/** What the walk asks of a checker about nodes of the file it walks. */
export interface SignalSiteTypes {
    typeOf(node: TS.Node): TypeFacts;
    /**
     * The declaration of the value `name` reads: a node of the walked file,
     * `'elsewhere'` for one in another file, or undefined for none.
     */
    declarationOf(name: TS.Identifier): TS.Node | 'elsewhere' | undefined;
}

/**
 * The signal a lowered track label plays: the expression its statement hands
 * to `__track` (lowerPatch.ts).
 */
function labelledSignal(
    ts: typeof TS,
    statement: TS.LabeledStatement,
): TS.Expression | undefined {
    const inner = statement.statement;
    if (!ts.isExpressionStatement(inner)) {
        return undefined;
    }
    const call = inner.expression;
    return ts.isCallExpression(call) &&
        ts.isIdentifier(call.expression) &&
        call.expression.text === TRACK_CALL &&
        call.arguments.length === 2
        ? call.arguments[1]
        : undefined;
}

/** The label whose track plays `node`, when it is a label's whole signal. */
function labelOfSignal(
    ts: typeof TS,
    node: TS.Node,
): TS.LabeledStatement | undefined {
    const statement = node.parent?.parent?.parent;
    return statement &&
        ts.isLabeledStatement(statement) &&
        labelledSignal(ts, statement) === node
        ? statement
        : undefined;
}

/**
 * Every value that is a module root or folds to mono where it is read. Whether
 * a value may be stereo is told from the schema as the patch is written: a
 * module's stereo mode and its inputs' channels, through `const` bindings.
 * `types` answers what the walk would ask a checker.
 */
export function collectSignalSites(
    ts: typeof TS,
    sourceFile: TS.SourceFile,
    types: SignalSiteTypes,
    tables: SignalSiteTables,
): SignalSite[] {
    const sites: SignalSite[] = [];

    /** `table[key]`, when the table itself holds that key. */
    const own = <V>(table: Record<string, V>, key: string): V | undefined =>
        Object.hasOwn(table, key) ? table[key] : undefined;

    /** The option classes of chain method `name`, if it is one. */
    const chainMethod = (name: string) => own(tables.chainMethods, name);

    const outputsOf = (type: TypeFacts): ResolvableOutput[] | undefined =>
        type.name === undefined ? undefined : own(tables.roots, type.name);

    const resolveType = (
        type: TypeFacts,
        inputClass: OutputClass,
    ): Resolved => {
        if (type.unknown) {
            return null;
        }
        const outputs = outputsOf(type);
        if (outputs) {
            return chooseOutput(outputs, inputClass);
        }
        const members = type.union
            ? type.union.filter((t) => !t.nullish)
            : type.elements;
        if (!members || members.length === 0) {
            return undefined;
        }
        const resolved = members.map((t) => resolveType(t, inputClass));
        if (resolved.every((r) => r === undefined)) {
            return undefined;
        }
        // Members that disagree, or mix roots with plain values, differ per
        // element at run time.
        return resolved.every((r) => r === resolved[0]) ? resolved[0] : null;
    };

    const position = (node: TS.Node): { line: number; column: number } => {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart(sourceFile),
        );
        return { column: character + 1, line: line + 1 };
    };

    const emit = (
        call: { line: number; column: number },
        slot: string,
        value: TS.Node,
        output: Resolved,
        insertable: boolean,
        fold: boolean,
        foldCalls?: FileCall[],
    ): void => {
        if (output !== undefined || fold) {
            sites.push({
                ...call,
                end: value.getEnd(),
                fold,
                ...(foldCalls && { foldCalls }),
                insertable,
                ...(output !== undefined && { output }),
                slot,
                start: value.getStart(sourceFile),
            });
        }
    };

    /** Whether `.name` can be written straight after `value`; a shorthand `{ key }` cannot take one. */
    const takesMember = (value: TS.Expression): boolean =>
        (ts.isIdentifier(value) &&
            !ts.isShorthandPropertyAssignment(value.parent)) ||
        ts.isPropertyAccessExpression(value) ||
        ts.isElementAccessExpression(value) ||
        ts.isCallExpression(value) ||
        ts.isTaggedTemplateExpression(value) ||
        ts.isParenthesizedExpression(value);

    /**
     * The signals `$g1(signals)` wraps, when `value` is a call to the DSL's
     * own group helper rather than one the patch declares.
     */
    const groupedSignals = (
        value: TS.Expression,
    ): TS.Expression | undefined => {
        if (
            !ts.isCallExpression(value) ||
            !ts.isIdentifier(value.expression) ||
            !SIGNAL_GROUP_HELPERS.has(value.expression.text) ||
            value.arguments.length !== 1 ||
            ts.isSpreadElement(value.arguments[0]) ||
            typeof types.declarationOf(value.expression) === 'object'
        ) {
            return undefined;
        }
        return value.arguments[0];
    };

    /**
     * A value written at `slot` of the call at `call`, read by an input that
     * folds a stereo signal when `folding`.
     */
    const emitValue = (
        call: { line: number; column: number },
        slot: string,
        expression: TS.Expression,
        inputClass: OutputClass,
        folding = false,
    ): void => {
        let value = expression;
        while (ts.isParenthesizedExpression(value)) {
            value = value.expression;
        }
        if (ts.isArrayLiteralExpression(value)) {
            value.elements.forEach((element, i) => {
                if (!ts.isSpreadElement(element)) {
                    emitValue(
                        call,
                        elementSlot(slot, i),
                        element,
                        inputClass,
                        folding,
                    );
                }
            });
            return;
        }
        const grouped = groupedSignals(value);
        if (grouped) {
            emitValue(call, slot, grouped, inputClass, folding);
            return;
        }
        const type = types.typeOf(value);
        const channels = folding ? channelsOf(value) : 'mono';
        emit(
            call,
            slot,
            expression,
            resolveType(type, inputClass),
            takesMember(expression) && type.elements === undefined,
            channels !== 'mono',
            channels === 'unknown' ? monoIfFilesAre(value) : undefined,
        );
    };

    /** Each `key: value` and shorthand `key` of an object literal. */
    const forEachField = (
        literal: TS.ObjectLiteralExpression,
        visitField: (key: string, value: TS.Expression) => void,
    ): void => {
        for (const property of literal.properties) {
            if (
                ts.isPropertyAssignment(property) &&
                ts.isIdentifier(property.name)
            ) {
                visitField(property.name.text, property.initializer);
            } else if (ts.isShorthandPropertyAssignment(property)) {
                visitField(property.name.text, property.name);
            }
        }
    };

    /** Arguments of a module call, `first` being the first positional they fill. */
    const emitModuleArgs = (
        call: { line: number; column: number },
        info: ModuleSiteInfo,
        args: readonly TS.Expression[],
        first: number,
    ): void => {
        const spread = args.findIndex((arg) => ts.isSpreadElement(arg));
        const placed = spread === -1 ? args : args.slice(0, spread);
        placed.forEach((arg, i) => {
            const index = first + i;
            if (index < info.positional.length) {
                const name = info.positional[index];
                const inputClass = info.inputs[name];
                if (inputClass) {
                    emitValue(
                        call,
                        name,
                        arg,
                        inputClass,
                        info.folds.includes(name),
                    );
                }
                return;
            }
            if (
                index !== info.positional.length ||
                !ts.isObjectLiteralExpression(arg)
            ) {
                return;
            }
            forEachField(arg, (key, value) => {
                const inputClass = info.inputs[key];
                if (inputClass) {
                    emitValue(
                        call,
                        key,
                        value,
                        inputClass,
                        info.folds.includes(key),
                    );
                }
            });
        });
    };

    /** `$saw` or `$tr808.kick` as written, when the callee is a dotted name. */
    const dottedName = (expression: TS.Expression): string | undefined => {
        if (ts.isIdentifier(expression)) {
            return expression.text;
        }
        if (ts.isPropertyAccessExpression(expression)) {
            const head = dottedName(expression.expression);
            return head ? `${head}.${expression.name.text}` : undefined;
        }
        return undefined;
    };

    /** Whether `type` is an output or collection: it has their methods. */
    const receivesSignals = (type: TypeFacts): boolean =>
        type.unknown || type.output;

    /**
     * The receiver and chain module of `receiver.a.b`, if `callee` is a
     * chain call: the longest trailing path that names a chainable module on
     * a receiver that reads signals.
     */
    const chainCall = (
        callee: TS.PropertyAccessExpression,
    ):
        | { receiver: TS.Expression; module: ModuleSiteInfo; name: string }
        | undefined => {
        const names: string[] = [];
        let found:
            | { receiver: TS.Expression; module: ModuleSiteInfo; name: string }
            | undefined;
        let node: TS.Expression = callee;
        while (ts.isPropertyAccessExpression(node)) {
            names.unshift(node.name.text);
            node = node.expression;
            const name = `$${names.join('.')}`;
            const module = own(tables.modules, name);
            if (module?.chainable && receivesSignals(types.typeOf(node))) {
                found = { module, name, receiver: node };
            }
        }
        return found;
    };

    /**
     * Whether `type` is always mono: plain data (numbers, strings, booleans,
     * `undefined`, and arrays of them) or a type the tables name mono.
     */
    const isPlain = (type: TypeFacts): boolean =>
        type.plain ||
        (type.name !== undefined && tables.monoTypes.includes(type.name)) ||
        (type.union ?? type.elements)?.every(isPlain) === true;

    /** The `const` declarations being followed, so a cycle reads as unknown. */
    const following = new Set<TS.Node>();

    /** The declaration in this patch of the value `name` reads, if any. */
    const declared = (name: TS.Identifier): TS.Node | undefined => {
        const found = types.declarationOf(name);
        return found === 'elsewhere' ? undefined : found;
    };

    /** Whether `declaration` is a `const` of this patch with a value, and not already being followed. */
    const isFollowable = (
        declaration: TS.Node | undefined,
    ): declaration is TS.VariableDeclaration & {
        initializer: TS.Expression;
    } =>
        declaration !== undefined &&
        ts.isVariableDeclaration(declaration) &&
        declaration.initializer !== undefined &&
        declaration.getSourceFile() === sourceFile &&
        (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const) !== 0 &&
        !following.has(declaration);

    /** `read()`, with `declaration` marked as followed while it runs. */
    const follow = <T>(declaration: TS.Node, read: () => T): T => {
        following.add(declaration);
        try {
            return read();
        } finally {
            following.delete(declaration);
        }
    };

    /** Each expression's channels once told, as a `const` is read many times. */
    const told = new Map<TS.Node, Channels>();

    /**
     * While set, a call whose file decides its channels reads as mono and
     * joins this set, so a value's channels are told as they would be were
     * every file it plays mono.
     */
    let filesAssumedMono: Set<FileCall> | undefined;

    /** Each expression's channels and file calls when files read as mono. */
    const toldFilesMono = new Map<
        TS.Node,
        { channels: Channels; calls: FileCall[] }
    >();

    /** One `FileCall` per call node, so a set holds each once. */
    const fileCalls = new Map<TS.Node, FileCall>();

    /**
     * The channels of the file `call` plays: unknown, or mono while files are
     * assumed mono.
     */
    const fileChannels = (call: FileCallNode): Channels => {
        if (!filesAssumedMono) {
            return 'unknown';
        }
        let fileCall = fileCalls.get(call.node);
        if (!fileCall) {
            const { expression } = call.node;
            fileCall = {
                ...position(
                    ts.isPropertyAccessExpression(expression)
                        ? expression.name
                        : expression,
                ),
                end: call.node.getEnd(),
                module: call.module,
                start: call.node.getStart(sourceFile),
            };
            fileCalls.set(call.node, fileCall);
        }
        filesAssumedMono.add(fileCall);
        return 'mono';
    };

    /** The file calls `value` folds through, when it is mono if they all are. */
    const monoIfFilesAre = (value: TS.Expression): FileCall[] | undefined => {
        filesAssumedMono = new Set();
        try {
            const channels = channelsOf(value);
            return channels === 'mono' && filesAssumedMono.size > 0
                ? [...filesAssumedMono]
                : undefined;
        } finally {
            filesAssumedMono = undefined;
        }
    };

    /** What `expression` carries, mono, stereo or unknown, told without running it. */
    const channelsOf = (expression: TS.Expression): Channels => {
        if (filesAssumedMono) {
            let entry = toldFilesMono.get(expression);
            if (!entry) {
                const outer = filesAssumedMono;
                filesAssumedMono = new Set();
                try {
                    const channels = tellChannels(expression);
                    entry = { calls: [...filesAssumedMono], channels };
                } finally {
                    filesAssumedMono = outer;
                }
                toldFilesMono.set(expression, entry);
            }
            for (const call of entry.calls) {
                filesAssumedMono.add(call);
            }
            return entry.channels;
        }
        let channels = told.get(expression);
        if (channels === undefined) {
            channels = tellChannels(expression);
            told.set(expression, channels);
        }
        return channels;
    };

    const tellChannels = (expression: TS.Expression): Channels => {
        let value = expression;
        while (
            ts.isParenthesizedExpression(value) ||
            ts.isAsExpression(value) ||
            ts.isNonNullExpression(value) ||
            ts.isSatisfiesExpression(value)
        ) {
            value = value.expression;
        }
        if (
            ts.isLiteralExpression(value) ||
            ts.isTemplateExpression(value) ||
            ts.isTaggedTemplateExpression(value) ||
            isPlain(types.typeOf(value))
        ) {
            return 'mono';
        }
        if (ts.isArrayLiteralExpression(value)) {
            return collectionChannels(
                value.elements.map((element) =>
                    channelsOf(
                        ts.isSpreadElement(element)
                            ? element.expression
                            : element,
                    ),
                ),
            );
        }
        if (ts.isIdentifier(value)) {
            return identifierChannels(value);
        }
        // Either side may be the value.
        if (ts.isConditionalExpression(value)) {
            return collectionChannels([
                channelsOf(value.whenTrue),
                channelsOf(value.whenFalse),
            ]);
        }
        if (
            ts.isBinaryExpression(value) &&
            (value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
                value.operatorToken.kind === ts.SyntaxKind.BarBarToken)
        ) {
            return collectionChannels([
                channelsOf(value.left),
                channelsOf(value.right),
            ]);
        }
        if (ts.isPropertyAccessExpression(value)) {
            return memberChannels(value.expression, value.name.text);
        }
        if (ts.isElementAccessExpression(value)) {
            const key = value.argumentExpression;
            // A lane carries its collection's channels.
            return ts.isStringLiteralLike(key)
                ? memberChannels(value.expression, key.text)
                : channelsOf(value.expression);
        }
        if (ts.isCallExpression(value)) {
            return callChannels(value);
        }
        return 'unknown';
    };

    /**
     * What `receiver.name` carries: an output or member carries its module's
     * channels, but a `mono` output, or a member the tables name mono, is mono.
     */
    const memberChannels = (
        receiver: TS.Expression,
        name: string,
    ): Channels => {
        if (name.startsWith('_') && isMonoOutput(receiver, name.slice(1))) {
            return 'mono';
        }
        const { name: typeName } = types.typeOf(receiver);
        if (
            typeName !== undefined &&
            own(tables.monoMembers, typeName)?.includes(name)
        ) {
            return 'mono';
        }
        return channelsOf(receiver);
    };

    /** Chain methods that hand back their receiver. */
    const RETURNS_RECEIVER = new Set(['scope', 'pianoroll']);

    /** Methods that hand back some of their receiver's lanes. */
    const TAKES_LANES = new Set(['lane', 'slice']);

    /**
     * Whether `expression._port` is a `mono` output: `expression` is a module
     * call, through parentheses, `const` bindings, `.concat(...)` and chain
     * methods that hand back their receiver.
     */
    const isMonoOutput = (expression: TS.Expression, port: string): boolean => {
        let value = expression;
        while (
            ts.isParenthesizedExpression(value) ||
            ts.isAsExpression(value) ||
            ts.isNonNullExpression(value) ||
            ts.isSatisfiesExpression(value)
        ) {
            value = value.expression;
        }
        if (ts.isIdentifier(value)) {
            const declaration = declared(value);
            return (
                isFollowable(declaration) &&
                follow(declaration, () =>
                    isMonoOutput(declaration.initializer, port),
                )
            );
        }
        if (!ts.isCallExpression(value)) {
            return false;
        }
        const callee = value.expression;
        const name = dottedName(callee);
        const module = name ? own(tables.modules, name) : undefined;
        if (module) {
            return module.monoOutputs.includes(port);
        }
        if (!ts.isPropertyAccessExpression(callee)) {
            return false;
        }
        const chain = chainCall(callee);
        if (chain) {
            return chain.module.monoOutputs.includes(port);
        }
        if (RETURNS_RECEIVER.has(callee.name.text)) {
            return isMonoOutput(callee.expression, port);
        }
        // A multi-output module's outputs join output by output.
        if (callee.name.text === 'concat') {
            return [callee.expression, ...value.arguments].every(
                (part) => !ts.isSpreadElement(part) && isMonoOutput(part, port),
            );
        }
        return false;
    };

    const identifierChannels = (name: TS.Identifier): Channels => {
        const found = types.declarationOf(name);
        const declaration = found === 'elsewhere' ? undefined : found;
        if (isFollowable(declaration)) {
            return follow(declaration, () =>
                channelsOf(declaration.initializer),
            );
        }
        if (declaration && ts.isBindingElement(declaration)) {
            return bindingChannels(declaration);
        }
        if (found === 'elsewhere') {
            const global = own(tables.globals, name.text);
            if (global && global !== 'collection') {
                return global;
            }
        }
        return 'unknown';
    };

    /**
     * What a name destructured straight from a `const` carries: the member
     * or element it takes, or either it or its default when it has one.
     */
    const bindingChannels = (element: TS.BindingElement): Channels => {
        const pattern = element.parent;
        const declaration = pattern.parent;
        if (element.dotDotDotToken || !isFollowable(declaration)) {
            return 'unknown';
        }
        const source = declaration.initializer;
        const taken = follow(declaration, (): Channels => {
            if (ts.isObjectBindingPattern(pattern)) {
                const key = element.propertyName ?? element.name;
                return ts.isIdentifier(key)
                    ? memberChannels(source, key.text)
                    : 'unknown';
            }
            const index = pattern.elements.indexOf(element);
            const written =
                ts.isArrayLiteralExpression(source) &&
                source.elements
                    .slice(0, index + 1)
                    .every((e) => !ts.isSpreadElement(e))
                    ? source.elements[index]
                    : undefined;
            return channelsOf(written ?? source);
        });
        return element.initializer
            ? collectionChannels([taken, channelsOf(element.initializer)])
            : taken;
    };

    /**
     * The channels of a module given its arguments, `first` being the
     * positional they start at; `call` is the call that builds it.
     */
    const moduleChannels = (
        info: ModuleSiteInfo,
        call: FileCallNode,
        args: readonly TS.Expression[],
        first: number,
        receiver?: TS.Expression,
    ): Channels => {
        if (info.stereo === 'mono' || info.stereo === 'stereo') {
            return info.stereo;
        }
        // A file decides, which only a run can tell.
        if (info.stereo === 'derived') {
            return fileChannels(call);
        }
        const inputs: Channels[] = receiver ? [channelsOf(receiver)] : [];
        args.forEach((arg, i) => {
            const index = first + i;
            if (ts.isSpreadElement(arg)) {
                inputs.push('unknown');
            } else if (index < info.positional.length) {
                const name = info.positional[index];
                if (info.inputs[name] || info.buffers.includes(name)) {
                    inputs.push(channelsOf(arg));
                }
            } else if (ts.isObjectLiteralExpression(arg)) {
                forEachField(arg, (key, field) => {
                    if (info.inputs[key] || info.buffers.includes(key)) {
                        inputs.push(channelsOf(field));
                    }
                });
            } else if (!isPlain(types.typeOf(arg))) {
                inputs.push('unknown');
            }
        });
        return liftedChannels(inputs);
    };

    const callChannels = (node: TS.CallExpression): Channels => {
        const callee = node.expression;
        const name = dottedName(callee);
        const module = name ? own(tables.modules, name) : undefined;
        if (module) {
            return moduleChannels(
                module,
                { module: name!, node },
                node.arguments,
                0,
            );
        }
        // A group only arranges its signals' lanes; their channels stand.
        const grouped = groupedSignals(node);
        if (grouped) {
            return channelsOf(grouped);
        }
        const global =
            ts.isIdentifier(callee) && own(tables.globals, callee.text);
        if (global === 'collection') {
            return collectionChannels(node.arguments.map(channelsOf));
        }
        if (global) {
            return global;
        }
        if (!ts.isPropertyAccessExpression(callee)) {
            return 'unknown';
        }
        const chain = chainCall(callee);
        if (chain) {
            return moduleChannels(
                chain.module,
                { module: chain.name, node },
                node.arguments,
                1,
                chain.receiver,
            );
        }
        if (
            RETURNS_RECEIVER.has(callee.name.text) ||
            TAKES_LANES.has(callee.name.text)
        ) {
            return channelsOf(callee.expression);
        }
        // A pattern plays through a `$cycle` of its own.
        const cycle = own(tables.modules, '$cycle');
        if (
            callee.name.text === 'cycle' &&
            cycle &&
            isPlain(types.typeOf(callee.expression))
        ) {
            return moduleChannels(
                cycle,
                { module: '$cycle', node },
                node.arguments,
                1,
                callee.expression,
            );
        }
        // `.range()` builds a `$remap`, which lifts with its bounds.
        if (callee.name.text === 'range') {
            return liftedChannels([
                channelsOf(callee.expression),
                ...node.arguments.map(channelsOf),
            ]);
        }
        if (callee.name.text === 'concat') {
            return collectionChannels([
                channelsOf(callee.expression),
                ...node.arguments.map(channelsOf),
            ]);
        }
        return 'unknown';
    };

    /** Whether `expression` is a `.track(...)`, scoped or not. */
    const isTrackChain = (expression: TS.Expression): boolean => {
        let e = expression;
        while (
            ts.isCallExpression(e) &&
            ts.isPropertyAccessExpression(e.expression)
        ) {
            if (e.expression.name.text === 'track') {
                return true;
            }
            if (e.expression.name.text !== 'scope') {
                return false;
            }
            e = e.expression.expression;
        }
        return false;
    };

    /**
     * Whether a mono track's label plays `node`: through the chain calls,
     * parentheses and `? :` branches around it, and through a top-level
     * `const` a label names.
     */
    const playsMono = (node: TS.Node, depth = 0): boolean => {
        let value: TS.Node = node;
        for (;;) {
            const parent: TS.Node = value.parent;
            if (
                ts.isPropertyAccessExpression(parent) ||
                ts.isParenthesizedExpression(parent) ||
                (ts.isCallExpression(parent) && parent.expression === value) ||
                (ts.isConditionalExpression(parent) &&
                    parent.condition !== value)
            ) {
                value = parent;
                continue;
            }
            break;
        }
        const parent = value.parent;
        const label = labelOfSignal(ts, value);
        if (label) {
            const track = parseTrackLabel(label.label.text);
            return !('error' in track) && track.mono;
        }
        if (
            depth < 4 &&
            ts.isVariableDeclaration(parent) &&
            parent.initializer === value &&
            ts.isIdentifier(parent.name)
        ) {
            const name = parent.name.text;
            let found = false;
            const visit = (n: TS.Node): void => {
                if (
                    !found &&
                    ts.isIdentifier(n) &&
                    n.text === name &&
                    n !== parent.name &&
                    playsMono(n, depth + 1)
                ) {
                    found = true;
                }
                if (!found) {
                    ts.forEachChild(n, visit);
                }
            };
            visit(sourceFile);
            return found;
        }
        return false;
    };

    /** Whether `call` is a `.track(...)` a mono track's label plays. */
    const isMonoTrackCall = (call: TS.CallExpression): boolean =>
        playsMono(call);

    const visitCall = (node: TS.CallExpression): void => {
        const callee = node.expression;
        const name = dottedName(callee);
        const module = name ? own(tables.modules, name) : undefined;
        if (module) {
            const site = position(
                ts.isPropertyAccessExpression(callee) ? callee.name : callee,
            );
            emitModuleArgs(site, module, node.arguments, 0);
            return;
        }
        if (!ts.isPropertyAccessExpression(callee)) {
            return;
        }
        const site = position(callee.name);
        const chain = chainCall(callee);
        if (chain) {
            const receiverName = chain.module.positional[0];
            emitValue(
                site,
                receiverName,
                chain.receiver,
                chain.module.inputs[receiverName] ?? 'cv',
                chain.module.folds.includes(receiverName),
            );
            emitModuleArgs(site, chain.module, node.arguments, 1);
            return;
        }
        if (
            callee.name.text === 'pipeMix' &&
            node.arguments.length > 1 &&
            receivesSignals(types.typeOf(callee.expression))
        ) {
            emitValue(site, MIX_SLOT, node.arguments[1], 'cv');
            return;
        }
        const optionClasses = chainMethod(callee.name.text);
        if (optionClasses && receivesSignals(types.typeOf(callee.expression))) {
            // A mono track folds what it plays, gain included.
            const method = callee.name.text;
            const monoTrack = method === 'track' && isMonoTrackCall(node);
            const folding =
                method !== 'track'
                    ? []
                    : monoTrack
                      ? ['gain']
                      : STEREO_TRACK_FOLDING;
            if (!FOLLOWS_RECEIVER.has(method)) {
                emitValue(
                    site,
                    RECEIVER_SLOT,
                    callee.expression,
                    'cv',
                    monoTrack,
                );
            }
            node.arguments.forEach((arg, i) => {
                if (ts.isObjectLiteralExpression(arg)) {
                    forEachField(arg, (key, value) =>
                        emitValue(
                            site,
                            optionSlot(i, key),
                            value,
                            optionClasses[key] ?? 'cv',
                            folding.includes(key),
                        ),
                    );
                } else {
                    emitValue(site, argumentSlot(i), arg, 'cv', false);
                }
            });
        }
    };

    const visit = (node: TS.Node): void => {
        if (ts.isCallExpression(node)) {
            visitCall(node);
        }
        ts.forEachChild(node, visit);
    };
    // A track label reads its expression as the track's signal, which the
    // run records where the signal is written. A mono track folds it.
    for (const statement of sourceFile.statements) {
        const labelled =
            ts.isLabeledStatement(statement) && labelledSignal(ts, statement);
        if (!labelled) {
            continue;
        }
        const track = parseTrackLabel(statement.label.text);
        // A `.track(...)` reads its receiver itself, as a chain method.
        const typeName = types.typeOf(labelled).symbol;
        if (
            'error' in track ||
            isTrackChain(labelled) ||
            typeName === 'Track'
        ) {
            continue;
        }
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(
            labelled.getStart(sourceFile),
        );
        emitValue(
            { column: character + 1, line: line + 1 },
            RECEIVER_SLOT,
            labelled,
            'cv',
            track.mono,
        );
    }
    visit(sourceFile);
    return sites;
}
