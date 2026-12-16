import {
    beforeSpread,
    callArguments,
    elementsOf,
    forEachArgument,
    isGlobal,
    isIdentifier,
    isNode,
    memberName,
    methodCall,
    propertyName,
    unwrapExpression,
    type Binding,
    type CallExpression,
    type Identifier,
    type ScopeIndex,
    type ShorelineNode,
    type ValueBindingReference,
} from '@shoreline/lang';
import {
    collectionChannels,
    liftedChannels,
    type Channels,
} from '../../shared/dsl/channels';
import { PATTERN_TYPES } from '../../shared/dsl/libTypeNames';
import {
    GLOBAL_CHANNELS,
    MONO_MEMBERS,
    type SignalSiteTables,
} from '../../shared/dsl/signalSites';
import {
    anchorOf,
    type CallReader,
    chainSteps,
    isSpread,
    type ModuleCall,
    own,
} from './calls';
import type { FileCall, TypeFacts, TypeOf } from './types';

/** Chain methods that hand back their receiver. */
const RETURNS_RECEIVER = new Set(['scope', 'pianoroll']);

/** Methods that hand back some of their receiver's lanes. */
const TAKES_LANES = new Set(['lane', 'slice']);

/** Literals, which are never stereo. */
const MONO_TYPES = new Set([
    'InvalidPatternQuote',
    'Literal',
    'TaggedTemplateExpression',
    'TemplateLiteral',
]);

/**
 * Tells whether values of a patch may be stereo without running it: from the
 * schema's stereo modes and the channels of each module's inputs, through
 * names whose value never changes.
 */
export class ChannelReader {
    /** The names being followed, so that a cycle reads as unknown. */
    private readonly following = new Set<unknown>();

    /** Each expression's channels once told, as a name is read many times. */
    private readonly told = new Map<ShorelineNode, Channels>();

    /**
     * While set, a call whose file decides its channels reads as mono and
     * joins this set, so a value's channels are told as they would be were
     * every file it plays mono.
     */
    private filesAssumedMono: Set<FileCall> | null = null;

    /** Each expression's channels and file calls when files read as mono. */
    private readonly toldFilesMono = new Map<
        ShorelineNode,
        { channels: Channels; calls: readonly FileCall[] }
    >();

    /** One `FileCall` per call node, so a set holds each once. */
    private readonly fileCalls = new Map<ShorelineNode, FileCall>();

    constructor(
        private readonly scopes: ScopeIndex,
        private readonly tables: SignalSiteTables,
        private readonly calls: CallReader,
        private readonly typeOf: TypeOf,
    ) {}

    /** What `expression` carries: mono, stereo or unknown. */
    channelsOf(expression: ShorelineNode): Channels {
        if (!this.filesAssumedMono) {
            let channels = this.told.get(expression);
            if (channels === undefined) {
                this.tellSteps(expression, this.told);
                channels = this.tellChannels(expression);
                this.told.set(expression, channels);
            }
            return channels;
        }
        let entry = this.toldFilesMono.get(expression);
        if (!entry) {
            const outer = this.filesAssumedMono;
            this.filesAssumedMono = new Set();
            try {
                this.tellSteps(expression, this.toldFilesMono);
                this.filesAssumedMono.clear();
                const channels = this.tellChannels(expression);
                entry = { calls: [...this.filesAssumedMono], channels };
            } finally {
                this.filesAssumedMono = outer;
            }
            this.toldFilesMono.set(expression, entry);
        }
        for (const call of entry.calls) {
            this.filesAssumedMono.add(call);
        }
        return entry.channels;
    }

    /** Tells what the chain that `expression` ends carries along the way. */
    private tellSteps(
        expression: ShorelineNode,
        told: ReadonlyMap<ShorelineNode, unknown>,
    ): void {
        for (const step of chainSteps(expression, (call) => told.has(call))) {
            this.channelsOf(step);
        }
    }

    /** The file calls `value` folds through, when it is mono if they all are. */
    monoIfFilesAre(value: ShorelineNode): readonly FileCall[] | undefined {
        this.filesAssumedMono = new Set();
        try {
            const channels = this.channelsOf(value);
            return channels === 'mono' && this.filesAssumedMono.size > 0
                ? [...this.filesAssumedMono]
                : undefined;
        } finally {
            this.filesAssumedMono = null;
        }
    }

    /**
     * The channels of the file `call` plays: unknown, or mono while files are
     * assumed mono.
     */
    private fileChannels(call: CallExpression, module: string): Channels {
        if (!this.filesAssumedMono) {
            return 'unknown';
        }
        let fileCall = this.fileCalls.get(call);
        if (!fileCall) {
            const { end, start } = call;
            fileCall = { anchor: anchorOf(call), end, module, start };
            this.fileCalls.set(call, fileCall);
        }
        this.filesAssumedMono.add(fileCall);
        return 'mono';
    }

    /**
     * Whether `type` is always mono: plain data (numbers, strings, booleans,
     * `undefined`, and arrays of them) or a pattern, the mono `$cycle` that plays it.
     */
    private isPlain(type: TypeFacts): boolean {
        return (
            type.plain ||
            (type.name !== undefined && PATTERN_TYPES.includes(type.name)) ||
            (type.union ?? type.elements)?.every((t) => this.isPlain(t)) ===
                true
        );
    }

    /** `read()` of the value `name` has, or null when that is not known. */
    private followed<T>(
        name: Identifier | ValueBindingReference,
        read: (init: ShorelineNode) => T,
    ): T | null {
        const binding = this.scopes.resolve(name);
        return binding?.init ? this.follow(binding, binding.init, read) : null;
    }

    /** `read(init)`, or null while `key` is already being followed. */
    private follow<T>(
        key: unknown,
        init: ShorelineNode,
        read: (init: ShorelineNode) => T,
    ): T | null {
        if (this.following.has(key)) {
            return null;
        }
        this.following.add(key);
        try {
            return read(init);
        } finally {
            this.following.delete(key);
        }
    }

    private tellChannels(expression: ShorelineNode): Channels {
        const value = unwrapExpression(expression);
        if (MONO_TYPES.has(value.type) || this.isPlain(this.typeOf(value))) {
            return 'mono';
        }
        if (value.type === 'ArrayExpression') {
            return this.channelsOfAll(elementsOf(value));
        }
        if (isIdentifier(value) || value.type === 'ValueBindingReference') {
            return this.nameChannels(value);
        }
        if (value.type === 'BlockExpression') {
            const last = value.body.at(-1);
            return last?.type === 'ExpressionStatement'
                ? this.channelsOf(last.expression)
                : 'mono';
        }
        // Either side may be the value.
        if (value.type === 'ConditionalExpression') {
            return this.channelsOfAll([value.consequent, value.alternate]);
        }
        if (
            value.type === 'LogicalExpression' &&
            (value.operator === '??' || value.operator === '||')
        ) {
            return this.channelsOfAll([value.left, value.right]);
        }
        if (value.type === 'MemberExpression') {
            const name = memberName(value);
            if (name !== null) {
                return this.memberChannels(value.object, name);
            }
            // A lane carries its collection's channels.
            return value.computed ? this.channelsOf(value.object) : 'unknown';
        }
        return value.type === 'CallExpression'
            ? this.callChannels(value)
            : 'unknown';
    }

    /** The channels of a collection of `values`, where a hole is mono. */
    private channelsOfAll(values: readonly unknown[]): Channels {
        return collectionChannels(
            values
                .filter(isNode)
                .map((value) =>
                    this.channelsOf(isSpread(value) ? value.argument : value),
                ),
        );
    }

    /**
     * What `receiver.name` carries: an output or member carries its module's
     * channels, but a `mono` output, or a member the tables name mono, is mono.
     */
    private memberChannels(receiver: ShorelineNode, name: string): Channels {
        if (
            name.startsWith('_') &&
            this.isMonoOutput(receiver, name.slice(1))
        ) {
            return 'mono';
        }
        const { name: typeName } = this.typeOf(receiver);
        return typeName !== undefined &&
            own(MONO_MEMBERS, typeName)?.includes(name)
            ? 'mono'
            : this.channelsOf(receiver);
    }

    /**
     * Whether `expression._port` is a `mono` output: `expression` is a module
     * call, through fixed names, `.concat(...)` and chain methods that hand
     * back their receiver.
     */
    private isMonoOutput(expression: ShorelineNode, port: string): boolean {
        const value = unwrapExpression(expression);
        if (isIdentifier(value) || value.type === 'ValueBindingReference') {
            return (
                this.followed(value, (init) =>
                    this.isMonoOutput(init, port),
                ) === true
            );
        }
        if (value.type === 'BlockExpression') {
            const last = value.body.at(-1);
            return (
                last?.type === 'ExpressionStatement' &&
                this.isMonoOutput(last.expression, port)
            );
        }
        if (value.type !== 'CallExpression') {
            return false;
        }
        const module = this.calls.moduleCall(value);
        if (module) {
            return module.info.monoOutputs.includes(port);
        }
        const method = methodCall(value);
        if (method && RETURNS_RECEIVER.has(method.name)) {
            return this.isMonoOutput(method.object, port);
        }
        // A multi-output module's outputs join output by output.
        return (
            method?.name === 'concat' &&
            [method.object, ...callArguments(value)].every(
                (part) => !isSpread(part) && this.isMonoOutput(part, port),
            )
        );
    }

    private nameChannels(name: Identifier | ValueBindingReference): Channels {
        const binding = this.scopes.resolve(name);
        if (!binding) {
            if (name.type === 'ValueBindingReference') {
                return 'unknown';
            }
            const global = own(GLOBAL_CHANNELS, name.name);
            return global && global !== 'collection' ? global : 'unknown';
        }
        return (
            this.followed(name, (init) => this.channelsOf(init)) ??
            this.destructuredChannels(binding)
        );
    }

    /**
     * What a name destructured straight from a `const` carries: the member
     * or element it takes, or either it or its default when it has one.
     */
    private destructuredChannels({ kind, node }: Binding): Channels {
        let element: ShorelineNode = node;
        let around = this.scopes.parentOf(element);
        let fallback: ShorelineNode | null = null;
        if (around?.type === 'AssignmentPattern' && around.left === element) {
            fallback = around.right;
            element = around;
            around = this.scopes.parentOf(element);
        }
        const key = around && propertyName(around);
        const pattern =
            around && key !== null ? this.scopes.parentOf(around) : around;
        const declarator = pattern && this.scopes.parentOf(pattern);
        if (
            kind !== 'const' ||
            !pattern ||
            declarator?.type !== 'VariableDeclarator' ||
            declarator.id !== pattern ||
            !isNode(declarator.init) ||
            (key === null && pattern.type !== 'ArrayPattern')
        ) {
            return 'unknown';
        }
        const taken = this.follow(declarator, declarator.init, (source) =>
            key === null
                ? this.elementChannels(pattern, element, source)
                : this.memberChannels(source, key),
        );
        if (taken === null) {
            return 'unknown';
        }
        return fallback
            ? collectionChannels([taken, this.channelsOf(fallback)])
            : taken;
    }

    /** What `element` of the array pattern takes from `source`. */
    private elementChannels(
        pattern: ShorelineNode,
        element: ShorelineNode,
        source: ShorelineNode,
    ): Channels {
        const index = elementsOf(pattern).indexOf(element);
        const placed = beforeSpread(elementsOf(source));
        return this.channelsOf(placed[index] ?? source);
    }

    /** The channels of the module `call` builds. */
    private moduleChannels(
        call: CallExpression,
        { first, info, name, receiver }: ModuleCall,
    ): Channels {
        if (info.stereo === 'mono' || info.stereo === 'stereo') {
            return info.stereo;
        }
        // A file decides, which only a run can tell.
        if (info.stereo === 'derived') {
            return this.fileChannels(call, name);
        }
        const inputs: Channels[] = receiver ? [this.channelsOf(receiver)] : [];
        const reads = (param: string) =>
            Boolean(own(info.inputs, param)) || info.buffers.includes(param);
        const names = info.positional.slice(first);
        const unread = forEachArgument(call, names, (param, value) => {
            if (reads(param)) {
                inputs.push(this.channelsOf(value));
            }
        });
        if (
            unread.some(
                (arg) => isSpread(arg) || !this.isPlain(this.typeOf(arg)),
            )
        ) {
            inputs.push('unknown');
        }
        return liftedChannels(inputs);
    }

    private callChannels(call: CallExpression): Channels {
        const module = this.calls.moduleCall(call);
        if (module) {
            return this.moduleChannels(call, module);
        }
        // A group only arranges its signals' lanes; their channels stand.
        const grouped = this.calls.groupedSignals(call);
        if (grouped) {
            return this.channelsOf(grouped);
        }
        const { callee } = call;
        const global =
            isGlobal(callee, this.scopes) && own(GLOBAL_CHANNELS, callee.name);
        if (global) {
            return global === 'collection'
                ? this.channelsOfAll(callArguments(call))
                : global;
        }
        const method = methodCall(call);
        return method
            ? this.methodChannels(call, method.object, method.name)
            : 'unknown';
    }

    private methodChannels(
        call: CallExpression,
        receiver: ShorelineNode,
        name: string,
    ): Channels {
        if (RETURNS_RECEIVER.has(name) || TAKES_LANES.has(name)) {
            return this.channelsOf(receiver);
        }
        // A pattern plays through a `$cycle` of its own.
        const cycle = own(this.tables.modules, '$cycle');
        if (name === 'cycle' && cycle && this.isPlain(this.typeOf(receiver))) {
            return this.moduleChannels(call, {
                first: 1,
                info: cycle,
                name: '$cycle',
                receiver,
            });
        }
        const parts = [receiver, ...callArguments(call)];
        // `.range()` builds a `$remap`, which lifts with its bounds.
        if (name === 'range') {
            return liftedChannels(parts.map((part) => this.channelsOf(part)));
        }
        return name === 'concat' ? this.channelsOfAll(parts) : 'unknown';
    }
}
