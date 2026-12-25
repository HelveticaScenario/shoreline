import {
    callAnchor,
    callArguments,
    calledModule,
    isGlobal,
    linkBefore,
    unwrapExpression,
    type CallExpression,
    type ScopeIndex,
    type ShorelineNode,
    type SpreadElement,
} from '@shoreline/lang';
import type {
    ModuleSiteInfo,
    SignalSiteTables,
} from '../../shared/dsl/signalSites';
import type { TypeFacts, TypeOf } from './types';

/** The helpers that tag a param value into a cartesian signal group. */
const SIGNAL_GROUP_HELPERS = new Set(['$g1', '$g2', '$g3']);

/** `table[key]`, when the table itself holds that key. */
export function own<V>(
    table: Readonly<Record<string, V>>,
    key: string,
): V | undefined {
    return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** How many links of a chain a reader can follow by calling itself. */
const MAX_NESTED_LINKS = 100;

/**
 * Calls along the chain that `value` ends, innermost first. A reader that reads
 * each in turn, keeping what it finds, follows few links by calling itself,
 * though a chain may be longer than the call stack. The chain ends early at a
 * call that `isRead`.
 */
export function chainSteps(
    value: ShorelineNode,
    isRead: (call: ShorelineNode) => boolean,
): ShorelineNode[] {
    const links: ShorelineNode[] = [];
    let link = linkBefore(unwrapExpression(value));
    while (link && !isRead(link)) {
        if (link.type === 'CallExpression') {
            links.push(link);
        }
        link = linkBefore(unwrapExpression(link));
    }
    return links
        .filter((_call, i) => i % MAX_NESTED_LINKS === MAX_NESTED_LINKS - 1)
        .reverse();
}

/** Where V8 names `call`: at the method's name, or else the callee. */
export function anchorOf(call: CallExpression): number {
    return callAnchor(call) ?? call.callee.start;
}

export function isSpread(node: ShorelineNode): node is SpreadElement {
    return node.type === 'SpreadElement';
}

/** A module call: what it builds, and where its written arguments start. */
export interface ModuleCall {
    info: ModuleSiteInfo;
    name: string;
    /** The positional param the first argument fills. */
    first: number;
    /** What a chain call hangs off, which fills the first param. */
    receiver?: ShorelineNode;
}

/** Tells which calls of a patch are the DSL's. */
export class CallReader {
    constructor(
        private readonly scopes: ScopeIndex,
        private readonly tables: SignalSiteTables,
        private readonly typeOf: TypeOf,
    ) {}

    /** Whether `value` is an output or collection: it has their methods. */
    receivesSignals(value: ShorelineNode): boolean {
        const type: TypeFacts = this.typeOf(value);
        return type.unknown || type.output;
    }

    /** The module `call` builds, called by its own name or chained. */
    moduleCall(call: CallExpression): ModuleCall | null {
        const { callee } = call;
        // A chained module needs a receiver that reads signals.
        const called = calledModule(callee, this.scopes, (name, receiver) => {
            const info = own(this.tables.modules, name);
            return !receiver ||
                (info?.chainable && this.receivesSignals(receiver))
                ? info
                : null;
        });
        return (
            called && {
                first: called.receiver ? 1 : 0,
                info: called.module,
                name: called.name,
                receiver: called.receiver,
            }
        );
    }

    /** The signals `$g1(signals)` wraps. */
    groupedSignals(value: ShorelineNode): ShorelineNode | null {
        if (value.type !== 'CallExpression') {
            return null;
        }
        const { callee } = value;
        if (
            !isGlobal(callee, this.scopes) ||
            !SIGNAL_GROUP_HELPERS.has(callee.name)
        ) {
            return null;
        }
        const args = callArguments(value);
        return args.length === 1 && !isSpread(args[0]) ? args[0] : null;
    }
}
