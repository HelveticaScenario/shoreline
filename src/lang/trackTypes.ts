import {
    isIdentifier,
    isNode,
    outerRange,
    type Identifier,
    type ShorelineNode,
} from './ast';
import { CALLBACKS } from './effects/methods';
import { functionOf } from './effects/values';
import { memberName, unwrapExpression } from './nodeQueries';
import type { Binding, ScopeIndex } from './scope';
import {
    SL_BUS_TYPE,
    SL_GROUP_TYPE,
    SL_MEMBER_TYPE,
    SL_RETURN_TYPE,
    SL_TAP_TYPE,
    SL_TRACK_TYPE,
} from './spanEmitter';

/** The modules that start the chain of a bus or a group. */
const ROOT_TYPES: ReadonlyMap<string, string> = new Map([
    ['$bus', SL_BUS_TYPE],
    ['$group', SL_GROUP_TYPE],
]);

/** A call in a chain, or the name of a member it reads (null if computed). */
type Step = typeof CALL | string | null;
const CALL = Symbol('call');

/**
 * The type of `name`. The checker reads it without looking at the statements
 * around it, which can use the same name.
 */
function typeOfName(name: string): string {
    return `${SL_RETURN_TYPE}<() => typeof ${name}>`;
}

/**
 * The type of what `steps` give from a value of `type`, by the types of the
 * members called, never of their arguments. A chain from any module but those
 * of `ROOT_TYPES` is any track's, whatever it calls.
 */
function typeAfter(type: string, steps: readonly Step[]): string | null {
    if (type === SL_TRACK_TYPE) {
        return type;
    }
    let after = type;
    for (const step of steps) {
        if (step === null) {
            return null;
        }
        after =
            step === CALL
                ? `${SL_RETURN_TYPE}<${after}>`
                : `${SL_MEMBER_TYPE}<${after}, ${JSON.stringify(step)}>`;
    }
    return after;
}

/** Whether the result of `fn`, a function, has a type written on it. */
function hasReturnType(fn: ShorelineNode): boolean {
    return 'returnType' in fn && !!fn.returnType;
}

/** Tells the types of chains that start from a module or a written type. */
class ChainReader {
    private readonly followed = new Set<Binding>();

    constructor(private readonly scopes: ScopeIndex) {}

    /** The type of the chain `value`, or null if only its value tells it. */
    typeOf(value: ShorelineNode): string | null {
        let next: unknown = value;
        const steps: Step[] = [];
        while (isNode(next)) {
            const node = unwrapExpression(next);
            if (isIdentifier(node)) {
                return this.typeOfRootName(node, steps);
            }
            if (node.type === 'CallExpression') {
                if (isIdentifier(node.callee)) {
                    return this.typeOfCall(node.callee, steps);
                }
                // What it gives is up to the function it is given.
                if (CALLBACKS.has(memberName(node.callee) ?? '')) {
                    return null;
                }
                steps.unshift(CALL);
                next = node.callee;
            } else if (node.type === 'MemberExpression') {
                steps.unshift(memberName(node));
                next = node.object;
            } else {
                return null;
            }
        }
        return null;
    }

    private typeOfRootName(
        name: Identifier,
        steps: readonly Step[],
    ): string | null {
        const binding = this.scopes.resolve(name);
        if (!binding) {
            return name.name.startsWith('$') ? SL_TRACK_TYPE : null;
        }
        if (!binding.init || this.followed.has(binding)) {
            return null;
        }
        this.followed.add(binding);
        const held = this.typeOf(binding.init);
        return held && typeAfter(held, steps);
    }

    private typeOfCall(
        callee: Identifier,
        steps: readonly Step[],
    ): string | null {
        const { name } = callee;
        const binding = this.scopes.resolve(callee);
        if (!binding) {
            return name.startsWith('$')
                ? typeAfter(ROOT_TYPES.get(name) ?? SL_TRACK_TYPE, steps)
                : null;
        }
        const called = functionOf(binding, this.scopes);
        // Only a name declared where the tracks are can be named there.
        return called &&
            hasReturnType(called) &&
            binding.scope === this.scopes.root
            ? typeAfter(`${SL_RETURN_TYPE}<${typeOfName(name)}>`, steps)
            : null;
    }
}

/**
 * The type of the name of a track whose value is `value`, kept in the variable
 * `valueName`. A chain that starts from a module, a function with a written
 * return type or a `const` holding one has a type that the members it calls
 * tell, never what they are given, so tracks can read each other freely. Any
 * other track's type is its value's, and the checker tells when that reads
 * itself.
 */
export function trackTypeOf(
    value: ShorelineNode,
    valueName: string,
    scopes: ScopeIndex,
): string {
    const type = new ChainReader(scopes).typeOf(value);
    return `${SL_TAP_TYPE}<${type ?? typeOfName(valueName)}>`;
}

/** Whether `call` calls a method of a track. */
function callsTrack(call: unknown, scopes: ScopeIndex): boolean {
    if (!isNode(call) || call.type !== 'CallExpression') {
        return false;
    }
    let callee: unknown = call.callee;
    while (isNode(callee) && callee.type === 'MemberExpression') {
        callee = callee.object;
    }
    return isIdentifier(callee) && scopes.resolve(callee)?.kind === 'track';
}

/**
 * The calls of tracks in the list `node`, at which the checker works out a
 * track's type to tell whether the code after them runs. A type that is the
 * track's value's can read that code, and so read itself.
 */
export function trackCallsInList(
    node: ShorelineNode,
    scopes: ScopeIndex,
): ShorelineNode[] {
    // The checker does not look inside a call's own parentheses.
    return node.type === 'SequenceExpression' && Array.isArray(node.expressions)
        ? node.expressions.filter(
              (call) =>
                  callsTrack(call, scopes) &&
                  outerRange(call).start === call.start,
          )
        : [];
}
