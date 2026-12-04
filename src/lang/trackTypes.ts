import {
    isIdentifier,
    isNode,
    outerRange,
    type Identifier,
    type ObjectExpression,
    type ShorelineNode,
} from './ast';
import { CALLBACK_RESULTS } from './effects/methods';
import {
    dotMember,
    isFunction,
    keyName,
    memberName,
    unwrapExpression,
} from './nodeQueries';
import type { Binding, ScopeIndex } from './scope';
import {
    SL_BUS_TYPE,
    SL_GROUP_TYPE,
    SL_MEMBER_TYPE,
    SL_RETURN_TYPE,
    SL_TAP_TYPE,
    SL_TRACK_TYPE,
} from './spanEmitter';

/** The globals that make a bus or a group, which a track can be. */
const ROOT_TYPES: ReadonlyMap<string, string> = new Map([
    ['$bus', SL_BUS_TYPE],
    ['$group', SL_GROUP_TYPE],
]);

/**
 * A call in a chain, or the name of a member it reads; null where the chain's
 * types cannot tell what it gives: a computed member, or a call that gives
 * what a function it is given gives.
 */
type Step = typeof CALL | string | null;
const CALL = Symbol('call');

/**
 * The type of `name`, a name or a dotted name. The checker reads it without
 * looking at the statements around it, which can use the same name.
 */
function typeOfName(name: string): string {
    return `${SL_RETURN_TYPE}<() => typeof ${name}>`;
}

/**
 * The type of what `steps` give from a value of `type`, by the types of the
 * members called, never of their arguments. A chain from any module but those
 * of `ROOT_TYPES`, or from a track's name, is any track's, whatever it calls.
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

/**
 * Whether `node` is a function whose result has a type written on it that
 * tells it whatever the function is given.
 */
function isTyped(node: ShorelineNode): boolean {
    return isFunction(node) && !!node.returnType && !node.typeParameters;
}

/** Whether the variable `name` declares has a type written on it. */
function hasWrittenType(name: Identifier): boolean {
    return 'typeAnnotation' in name && !!name.typeAnnotation;
}

/** Whether every member of the object `node` is a named, typed function. */
function holdsTypedFunctions(node: ShorelineNode): node is ObjectExpression {
    return (
        node.type === 'ObjectExpression' &&
        node.properties.every(
            (member) =>
                member.type === 'Property' &&
                member.kind === 'init' &&
                keyName(member.key, member.computed) !== null &&
                isTyped(member.value),
        )
    );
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
                const called = this.typedFunctionName(node.callee);
                if (called) {
                    return typeAfter(
                        `${SL_RETURN_TYPE}<${typeOfName(called)}>`,
                        steps,
                    );
                }
                if (isIdentifier(node.callee)) {
                    return this.typeOfModule(node.callee, steps);
                }
                const name = memberName(node.callee);
                steps.unshift(CALLBACK_RESULTS.has(name ?? '') ? null : CALL);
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
        if (binding.kind === 'track') {
            return SL_TRACK_TYPE;
        }
        if (this.isNameable(binding) && hasWrittenType(binding.node)) {
            return typeAfter(typeOfName(name.name), steps);
        }
        if (!binding.init || this.followed.has(binding)) {
            return null;
        }
        this.followed.add(binding);
        const held = this.typeOf(binding.init);
        return held && typeAfter(held, steps);
    }

    private typeOfModule(
        callee: Identifier,
        steps: readonly Step[],
    ): string | null {
        const { name } = callee;
        return name.startsWith('$') && !this.scopes.resolve(callee)
            ? typeAfter(ROOT_TYPES.get(name) ?? SL_TRACK_TYPE, steps)
            : null;
    }

    /** Whether a type where the tracks are declared can name `binding`. */
    private isNameable(binding: Binding): boolean {
        return binding.scope === this.scopes.root;
    }

    /**
     * The name, maybe dotted, by which a type where the tracks are declared
     * can read `callee`, when it is a typed function.
     */
    private typedFunctionName(callee: ShorelineNode): string | null {
        const names: string[] = [];
        let root = callee;
        for (let part = dotMember(root); part; part = dotMember(root)) {
            names.unshift(part.name);
            root = part.object;
        }
        const binding = isIdentifier(root) && this.scopes.resolve(root);
        const called =
            binding &&
            this.isNameable(binding) &&
            this.readBy(callee, new Set());
        return called && isTyped(called)
            ? [binding.name, ...names].join('.')
            : null;
    }

    /**
     * The function, namespace or object that the name or dotted name `node`
     * reads, where that is sure.
     */
    private readBy(
        node: ShorelineNode,
        seen: Set<Binding>,
    ): ShorelineNode | null {
        const part = dotMember(node);
        if (part) {
            const holder = this.readBy(part.object, seen);
            return holder && this.memberOf(holder, part.name, seen);
        }
        const binding = isIdentifier(node) && this.scopes.resolve(node);
        return binding ? this.heldBy(binding, seen) : null;
    }

    private heldBy(binding: Binding, seen: Set<Binding>): ShorelineNode | null {
        if (seen.has(binding)) {
            return null;
        }
        seen.add(binding);
        const { init, kind, node } = binding;
        if (kind === 'function' || kind === 'namespace') {
            return this.scopes.parentOf(node);
        }
        if (kind !== 'const' || !init) {
            return null;
        }
        return isIdentifier(init) || dotMember(init)
            ? this.readBy(init, seen)
            : init;
    }

    /** The member `name` of `holder`, a namespace or an object, if sure. */
    private memberOf(
        holder: ShorelineNode,
        name: string,
        seen: Set<Binding>,
    ): ShorelineNode | null {
        if (holdsTypedFunctions(holder)) {
            const member = holder.properties.find(
                (p) =>
                    p.type === 'Property' &&
                    keyName(p.key, p.computed) === name,
            );
            return member?.type === 'Property' ? member.value : null;
        }
        if (
            holder.type !== 'TSModuleDeclaration' ||
            holder.body?.type !== 'TSModuleBlock'
        ) {
            return null;
        }
        const binding = this.scopes.scopeAt(holder.body).bindings.get(name);
        return binding && this.isExported(binding)
            ? this.heldBy(binding, seen)
            : null;
    }

    /** Whether `binding`, declared in a namespace, is read from outside it. */
    private isExported(binding: Binding): boolean {
        for (
            let node = this.scopes.parentOf(binding.node);
            node && node.type !== 'TSModuleBlock';
            node = this.scopes.parentOf(node)
        ) {
            if (node.type === 'ExportNamedDeclaration') {
                return true;
            }
        }
        return false;
    }
}

/**
 * The type of the name of a track whose value is `value`, kept in the variable
 * `valueName`. A chain that starts from a module, a track's name, a typed
 * function, or a `const` holding one or with a written type has a type that
 * the members it calls tell, never what they are given, so tracks can read
 * each other freely. Any other track's type is its value's, and the checker
 * tells when that reads itself.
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
