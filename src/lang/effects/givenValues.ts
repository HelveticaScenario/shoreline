import {
    isIdentifier,
    isValueBindingReference,
    type CallExpression,
    type FunctionNode,
    type Identifier,
    type ShorelineNode,
    type ValueBindingReference,
} from '../ast';
import {
    isFunction,
    literalParts,
    memberName,
    resultsOf,
    returnedValues,
} from '../nodeQueries';
import type { Effect } from './effects';
import type { PatchFacts } from './patchFacts';
import type { ValueKinds } from './valueKinds';

/** Whether the library function `callee` sets what the patch has one of. */
export function setsPatch(callee: ShorelineNode): boolean {
    return isIdentifier(callee) && callee.name.startsWith('$set');
}

/** What code outside the patch can do with a value it is given. */
class GivenValue {
    readonly effects = new Set<Effect>();
    /** The functions of the patch in it. */
    readonly functions = new Set<FunctionNode>();
    private readonly returned = new Set<ShorelineNode>();

    constructor(
        private readonly facts: PatchFacts,
        private readonly kinds: ValueKinds,
        /** Whether it calls a function it is given. */
        private readonly calls: boolean,
    ) {}

    give(value: ShorelineNode): void {
        resultsOf(value).forEach((node) => {
            const parts = literalParts(node);
            if (parts) {
                parts.forEach((part) => this.give(part));
            } else if (isFunction(node)) {
                this.giveFunction(node);
            } else if (isIdentifier(node) || isValueBindingReference(node)) {
                this.giveName(node);
            } else if (node.type === 'CallExpression') {
                this.giveResult(node);
            } else {
                this.giveOther(node);
            }
        });
    }

    /** Gives a value that does not show in the code what it holds. */
    private giveOther(node: ShorelineNode): void {
        const kind = this.kinds.of(node);
        if (kind === 'library' && this.calls) {
            // It may be a function, which reads what it is called with.
            this.effects.add('members');
            const isSafe = this.kinds.isGlobal(node)
                ? !setsPatch(node)
                : node.type !== 'MemberExpression' ||
                  this.kinds.isSafeMethod(kind, memberName(node));
            if (!isSafe) {
                this.effects.add('changes');
            }
        } else if (kind !== 'library' && kind !== 'plain') {
            this.giveUnknown();
        }
    }

    private giveUnknown(): void {
        this.effects.add(this.calls ? 'changes' : 'members');
    }

    private giveName(node: Identifier | ValueBindingReference): void {
        const binding = this.facts.scopes.resolve(node);
        const fn = binding && this.kinds.functionOf(binding);
        if (fn) {
            this.giveFunction(fn);
        } else if (binding?.init && this.kinds.of(node) === 'library') {
            this.give(binding.init);
        } else if (binding?.kind !== 'track') {
            this.giveOther(node);
        }
    }

    /** Gives what the call `node` gives. */
    private giveResult(node: CallExpression): void {
        const { arguments: args, callee } = node;
        const giveReturned = () =>
            args.forEach((arg) => this.giveReturned(arg));
        if (this.kinds.of(node) === 'plain' || this.kinds.isGlobal(callee)) {
            return;
        }
        const object =
            callee.type === 'MemberExpression'
                ? this.kinds.of(callee.object)
                : 'unknown';
        const name = memberName(callee);
        if (object === 'library') {
            if (name === 'pipe') {
                giveReturned();
            }
        } else if (object === 'fresh' && callee.type === 'MemberExpression') {
            this.give(callee.object);
            giveReturned();
        } else if (object === 'array' && name === 'map') {
            giveReturned();
        } else if (object !== 'plain') {
            this.giveUnknown();
        }
    }

    /** Gives what `node` returns, when it is a function. */
    private giveReturned(node: ShorelineNode): void {
        const fn = this.kinds.functionAt(node);
        if (!fn) {
            this.give(node);
        } else if (!this.returned.has(fn)) {
            this.returned.add(fn);
            returnedValues(fn).forEach((value) => this.give(value));
        }
    }

    private giveFunction(fn: FunctionNode): void {
        this.functions.add(fn);
        this.giveReturned(fn);
    }
}

/**
 * What code outside the patch can do with the value of `node`: effects of its
 * own, and functions of the patch that it can run if it `calls` them.
 */
export function givenBy(
    node: ShorelineNode,
    facts: PatchFacts,
    kinds: ValueKinds,
    calls: boolean,
): Pick<GivenValue, 'effects' | 'functions'> {
    const given = new GivenValue(facts, kinds, calls);
    given.give(node);
    return given;
}
