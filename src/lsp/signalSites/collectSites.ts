import {
    buildScopes,
    callArguments,
    canChain,
    elementsOf,
    forEachArgument,
    forEachField,
    isNode,
    isPlayedMono,
    isTrackStatement,
    methodCall,
    outerRange,
    trackCallOf,
    walkAst,
    type CallExpression,
    type DotMember,
    type Program,
    type Property,
    type ScopeIndex,
    type ShorelineNode,
    type SourceSpan,
    type TrackStatement,
} from '@shoreline/lang';
import { PATTERN_TYPES } from '../../shared/dsl/libTypeNames';
import {
    argumentSlot,
    chooseOutput,
    elementSlot,
    MIX_SLOT,
    optionSlot,
    RECEIVER_SLOT,
    type OutputClass,
} from '../../shared/dsl/outputResolutionRule';
import {
    FOLLOWS_RECEIVER,
    CHAIN_METHODS,
    type SignalSiteTables,
} from '../../shared/dsl/signalSites';
import { anchorOf, CallReader, isSpread, type ModuleCall, own } from './calls';
import { ChannelReader } from './channelReader';
import type { SignalSite, TypeFacts, TypeOf } from './types';

/** The options of a stereo track that fold: its pan and spread go to `$pan`'s. */
const STEREO_TRACK_FOLDING = ['pan', 'spread'];

/** Pattern builder methods whose first argument is a mono-folded `$cycle` signal. */
const PATTERN_SIGNAL_METHODS = new Set(['groove', 'playhead', 'velocity']);

function isPatternType(type: TypeFacts): boolean {
    return (
        type.unknown ||
        (type.name !== undefined && PATTERN_TYPES.includes(type.name))
    );
}

/**
 * `undefined`: not a root. `null`: may be one, unknown until run. Otherwise
 * the output name.
 */
type Resolved = string | null | undefined;

function resolveType(
    type: TypeFacts,
    inputClass: OutputClass,
    tables: SignalSiteTables,
): Resolved {
    if (type.unknown) {
        return null;
    }
    const outputs =
        type.name === undefined ? undefined : own(tables.roots, type.name);
    if (outputs) {
        return chooseOutput(outputs, inputClass);
    }
    const members = type.union
        ? type.union.filter((t) => !t.nullish)
        : type.elements;
    if (!members || members.length === 0) {
        return undefined;
    }
    const resolved = members.map((t) => resolveType(t, inputClass, tables));
    if (resolved.every((r) => r === undefined)) {
        return undefined;
    }
    // Members that disagree, or mix roots with plain values, differ per
    // element at run time.
    return resolved.every((r) => r === resolved[0]) ? resolved[0] : null;
}

/** How a value is read: by the call at `anchor`, as `slot`. */
interface Reading {
    anchor: number;
    slot: string;
    inputClass: OutputClass;
    /** Whether the input folds a stereo signal to mono. */
    folding: boolean;
    /** Whether the value is written as a shorthand property. */
    shorthand?: boolean;
}

class SiteCollector {
    readonly sites: SignalSite[] = [];
    private readonly scopes: ScopeIndex;
    private readonly calls: CallReader;
    private readonly channels: ChannelReader;

    constructor(
        private readonly program: Program,
        private readonly typeOf: TypeOf,
        private readonly tables: SignalSiteTables,
        private readonly range: SourceSpan,
    ) {
        this.scopes = buildScopes(program);
        this.calls = new CallReader(this.scopes, tables, typeOf);
        this.channels = new ChannelReader(
            this.scopes,
            tables,
            this.calls,
            typeOf,
        );
    }

    collect(): void {
        for (const statement of this.program.body) {
            if (isTrackStatement(statement)) {
                this.visitTrack(statement);
            }
        }
        walkAst(this.program, (node) => {
            if (node.end < this.range.start || node.start > this.range.end) {
                return false;
            }
            if (node.type === 'CallExpression' && isNode(node.callee)) {
                this.visitCall(node);
            }
            return undefined;
        });
    }

    private inRange(value: ShorelineNode): boolean {
        const { end } = outerRange(value);
        return end >= this.range.start && end <= this.range.end;
    }

    /** A value written at `slot` of the call at `anchor`. */
    private emitValue(value: ShorelineNode, reading: Reading): void {
        const { anchor, folding, inputClass, shorthand, slot } = reading;
        if (value.type === 'ArrayExpression') {
            elementsOf(value).forEach((element, i) => {
                if (element && !isSpread(element)) {
                    this.emitValue(element, {
                        ...reading,
                        slot: elementSlot(slot, i),
                    });
                }
            });
            return;
        }
        const grouped = this.calls.groupedSignals(value);
        if (grouped) {
            this.emitValue(grouped, reading);
            return;
        }
        const span = outerRange(value);
        if (!this.inRange(value) || span.start === span.end) {
            return;
        }
        const type = this.typeOf(value);
        const output = resolveType(type, inputClass, this.tables);
        const channels = folding ? this.channels.channelsOf(value) : 'mono';
        const fold = channels !== 'mono';
        if (output === undefined && !fold) {
            return;
        }
        const foldCalls =
            channels === 'unknown'
                ? this.channels.monoIfFilesAre(value)
                : undefined;
        this.sites.push({
            ...span,
            anchor,
            fold,
            ...(foldCalls && { foldCalls }),
            insertable:
                type.elements === undefined && !shorthand && canChain(value),
            ...(output !== undefined && { output }),
            slot,
        });
    }

    /** The signals among the arguments of a module call. */
    private emitModuleArgs(
        call: CallExpression,
        { first, info }: ModuleCall,
        anchor: number,
    ): void {
        const emit = (name: string, value: ShorelineNode, field?: Property) => {
            const inputClass = own(info.inputs, name);
            if (inputClass) {
                this.emitValue(value, {
                    anchor,
                    folding: info.folds.includes(name),
                    inputClass,
                    shorthand: field?.shorthand,
                    slot: name,
                });
            }
        };
        forEachArgument(call, info.positional.slice(first), emit);
    }

    private visitCall(call: CallExpression): void {
        const module = this.calls.moduleCall(call);
        if (module) {
            const anchor = anchorOf(call);
            if (module.receiver) {
                const name = module.info.positional[0];
                this.emitValue(module.receiver, {
                    anchor,
                    folding: module.info.folds.includes(name),
                    inputClass: own(module.info.inputs, name) ?? 'cv',
                    slot: name,
                });
            }
            this.emitModuleArgs(call, module, anchor);
            return;
        }
        const method = methodCall(call);
        if (!method) {
            return;
        }
        const optionClasses = own(CHAIN_METHODS, method.name);
        if (
            (optionClasses || method.name === 'pipeMix') &&
            this.calls.receivesSignals(method.object)
        ) {
            this.visitMethod(call, method, optionClasses);
            return;
        }
        if (method.name === 'cycle') {
            const cycle = own(this.tables.modules, '$cycle');
            if (cycle && isPatternType(this.typeOf(method.object))) {
                this.emitModuleArgs(
                    call,
                    {
                        first: 1,
                        info: cycle,
                        name: '$cycle',
                        receiver: method.object,
                    },
                    anchorOf(call),
                );
            }
            return;
        }
        if (PATTERN_SIGNAL_METHODS.has(method.name)) {
            if (isPatternType(this.typeOf(method.object))) {
                const arg = callArguments(call)[0];
                if (arg && !isSpread(arg)) {
                    this.emitValue(arg, {
                        anchor: anchorOf(call),
                        folding: true,
                        inputClass: 'cv',
                        slot: argumentSlot(0),
                    });
                }
            }
        }
    }

    /** A method of collections that reads signals, or `.pipeMix`. */
    private visitMethod(
        call: CallExpression,
        { name, object: receiver }: DotMember,
        optionClasses: Readonly<Record<string, OutputClass>> | undefined,
    ): void {
        const anchor = anchorOf(call);
        const args = callArguments(call);
        if (!optionClasses) {
            if (args.length > 1) {
                this.emitValue(args[1], {
                    anchor,
                    folding: false,
                    inputClass: 'cv',
                    slot: MIX_SLOT,
                });
            }
            return;
        }
        // A mono track folds what it plays, gain included.
        const monoTrack = name === 'track' && isPlayedMono(call, this.scopes);
        const folding =
            name !== 'track' ? [] : monoTrack ? ['gain'] : STEREO_TRACK_FOLDING;
        if (!FOLLOWS_RECEIVER.has(name)) {
            this.emitValue(receiver, {
                anchor,
                folding: monoTrack,
                inputClass: 'cv',
                slot: RECEIVER_SLOT,
            });
        }
        args.forEach((arg, i) => {
            if (arg.type !== 'ObjectExpression') {
                this.emitValue(arg, {
                    anchor,
                    folding: false,
                    inputClass: 'cv',
                    slot: argumentSlot(i),
                });
                return;
            }
            forEachField(arg, (key, value, { shorthand }) =>
                this.emitValue(value, {
                    anchor,
                    folding: folding.includes(key),
                    inputClass: own(optionClasses, key) ?? 'cv',
                    shorthand,
                    slot: optionSlot(i, key),
                }),
            );
        });
    }

    /**
     * A track label reads its expression as the track's signal, which the run
     * records where the signal is written. A mono track folds it.
     */
    private visitTrack(track: TrackStatement): void {
        const { body, label } = track;
        if (
            !this.inRange(body) ||
            // A `.track(...)` reads its receiver itself, as a chain method.
            trackCallOf(body) ||
            this.typeOf(body).symbol === 'Track'
        ) {
            return;
        }
        this.emitValue(body, {
            anchor: outerRange(body).start,
            folding: label.parsed.mono,
            inputClass: 'cv',
            slot: RECEIVER_SLOT,
        });
    }
}

/**
 * Every value that is a module root or folds to mono where it is read, whose
 * end is in `range`. `typeOf` answers what the walk would ask a checker.
 */
export function collectSignalSites(
    program: Program,
    typeOf: TypeOf,
    tables: SignalSiteTables,
    range: SourceSpan,
): SignalSite[] {
    const collector = new SiteCollector(program, typeOf, tables, range);
    collector.collect();
    return collector.sites;
}
