import {
    isIdentifier,
    isNode,
    outerRange,
    type Identifier,
    type Program,
    type ShorelineNode,
    type TrackStatement,
} from './ast';
import { functionOf } from './effects/values';
import { cyclesIn, nameGraph, type GraphNode } from './nameGraph';
import { memberName, returnedValues, unwrapExpression } from './nodeQueries';
import { buildScopes, type Binding, type ScopeIndex } from './scope';
import {
    SL_BUS_TYPE,
    SL_GROUP_TYPE,
    SL_MEMBER_TYPE,
    SL_RETURN_TYPE,
    SL_TAP_TYPE,
    SL_TRACK_TYPE,
} from './spanEmitter';

/** How well the type of a track's value is known without its cycle. */
enum Sureness {
    Guessed,
    /** The type of another name, or a part of one. */
    Named,
    /** Told by the module it starts from. */
    Told,
}

/** The type of a track's value. */
interface RootType {
    type: string;
    sureness: Sureness;
}

const UNKNOWN: RootType = { sureness: Sureness.Guessed, type: SL_TRACK_TYPE };

/** The type of a chain that starts from the global `name`. */
function typeOfGlobal(name: string, type = SL_TRACK_TYPE): RootType {
    return name.startsWith('$') ? { sureness: Sureness.Told, type } : UNKNOWN;
}

/** The globals that start a track of another type. */
const ROOT_TYPES: ReadonlyMap<string, string> = new Map([
    ['$bus', SL_BUS_TYPE],
    ['$group', SL_GROUP_TYPE],
]);

/** The type of a value that is any one of `values`, but not which. */
function typeOfAny(values: readonly RootType[]): RootType {
    const [first] = values;
    if (!first) {
        return UNKNOWN;
    }
    const same = values.every(({ type }) => type === first.type);
    return {
        sureness: Math.min(...values.map(({ sureness }) => sureness)),
        type: same ? first.type : SL_TRACK_TYPE,
    };
}

/**
 * The type of `name`. The checker reads it without looking at the statements
 * around it, which can use the same name.
 */
export function typeOfName(name: string): string {
    return `${SL_RETURN_TYPE}<() => typeof ${name}>`;
}

/** The type of the name of a track whose value is a `valueType`. */
export function tapTypeOf(valueType: string): string {
    return `${SL_TAP_TYPE}<${valueType}>`;
}

/** Tells the types of values without reading anything in `cycle`. */
class RootReader {
    private readonly followed = new Set<Binding>();

    constructor(
        private readonly scopes: ScopeIndex,
        private readonly cycle: ReadonlySet<GraphNode>,
    ) {}

    /** The type of the value that the chain `value` starts from. */
    typeOf(value: ShorelineNode): RootType {
        let next: unknown = value;
        /** What is read off the root before anything is called on it. */
        let members: (string | null)[] = [];
        while (isNode(next)) {
            const node = unwrapExpression(next);
            if (isIdentifier(node)) {
                return this.typeOfRootName(node, members);
            }
            if (node.type === 'CallExpression' && isIdentifier(node.callee)) {
                return this.typeOfCall(node.callee, members);
            }
            if (node.type === 'CallExpression') {
                members = [];
                const { callee } = node;
                next =
                    isNode(callee) && callee.type === 'MemberExpression'
                        ? callee.object
                        : null;
            } else if (node.type === 'MemberExpression') {
                members.unshift(memberName(node));
                next = node.object;
            } else if (node.type === 'ConditionalExpression') {
                return this.typeOfBoth(node.consequent, node.alternate);
            } else if (
                node.type === 'LogicalExpression' &&
                node.operator !== '&&'
            ) {
                return this.typeOfBoth(node.left, node.right);
            } else {
                return UNKNOWN;
            }
        }
        return UNKNOWN;
    }

    private typeOfBoth(a: unknown, b: unknown): RootType {
        return typeOfAny(
            [a, b].filter(isNode).map((node) => this.typeOf(node)),
        );
    }

    private typeOfRootName(
        name: Identifier,
        members: readonly (string | null)[],
    ): RootType {
        const binding = this.scopes.resolve(name);
        if (!binding) {
            return typeOfGlobal(name.name);
        }
        if (binding.init && !this.followed.has(binding)) {
            this.followed.add(binding);
            const found = this.typeOf(binding.init);
            if (found.sureness === Sureness.Told) {
                return found;
            }
        }
        return this.isOutside(binding)
            ? this.memberOf(typeOfName(name.name), members)
            : UNKNOWN;
    }

    private typeOfCall(
        callee: Identifier,
        members: readonly (string | null)[],
    ): RootType {
        const binding = this.scopes.resolve(callee);
        if (!binding) {
            const { name } = callee;
            return typeOfGlobal(name, ROOT_TYPES.get(name));
        }
        const called = functionOf(binding, this.scopes);
        if (!called || this.followed.has(binding)) {
            return UNKNOWN;
        }
        if (this.isOutside(binding)) {
            return this.memberOf(
                `${SL_RETURN_TYPE}<${typeOfName(callee.name)}>`,
                members,
            );
        }
        if (members.length > 0) {
            return UNKNOWN;
        }
        this.followed.add(binding);
        return typeOfAny(
            returnedValues(called).map((value) => this.typeOf(value)),
        );
    }

    /** Whether the type of `binding` can be named where the tracks are. */
    private isOutside(binding: Binding): boolean {
        return binding.scope === this.scopes.root && !this.cycle.has(binding);
    }

    private memberOf(
        type: string,
        members: readonly (string | null)[],
    ): RootType {
        return members.includes(null)
            ? UNKNOWN
            : {
                  sureness: Sureness.Named,
                  type: members.reduce(
                      (of: string, name) =>
                          `${SL_MEMBER_TYPE}<${of}, ${JSON.stringify(name)}>`,
                      type,
                  ),
              };
    }
}

/** Whether the result of `fn`, a function, has a type written on it. */
function hasReturnType(fn: ShorelineNode | null): boolean {
    return !!fn && 'returnType' in fn && !!fn.returnType;
}

/** Whether `call` is a call that the checker reads to see if code after it runs. */
function mayEndThePatch(call: unknown, scopes: ScopeIndex): boolean {
    if (!isNode(call) || call.type !== 'CallExpression') {
        return false;
    }
    let callee: unknown = call.callee;
    while (isNode(callee) && callee.type === 'MemberExpression') {
        callee = callee.object;
    }
    const binding = isIdentifier(callee) ? scopes.resolve(callee) : null;
    return (
        binding?.kind === 'track' ||
        binding?.kind === 'namespace' ||
        (binding?.kind === 'function' &&
            !hasReturnType(scopes.parentOf(binding.node)))
    );
}

/**
 * The calls directly in `node` at which the checker would work out a track's
 * type to tell whether the code after them runs. That reads the track's value,
 * which can read what that code declares.
 */
export function callsReadToGoOn(
    node: ShorelineNode,
    scopes: ScopeIndex,
): ShorelineNode[] {
    if (node.type === 'ExpressionStatement') {
        const { expression } = node;
        return isNode(expression) && mayEndThePatch(expression, scopes)
            ? [expression]
            : [];
    }
    // The checker does not look inside a call's own parentheses.
    return node.type === 'SequenceExpression' && Array.isArray(node.expressions)
        ? node.expressions.filter(
              (call) =>
                  mayEndThePatch(call, scopes) &&
                  outerRange(call).start === call.start,
          )
        : [];
}

/**
 * The checker's type for the tracks whose values it could not work out, because
 * they read themselves through any other track, variable, function or `:=`
 * name. Every cycle holds at least one of them.
 */
export function cyclicTrackTypes(
    program: Program,
    tracks: readonly TrackStatement[],
): ReadonlyMap<TrackStatement, string> {
    const types = new Map<TrackStatement, string>();
    if (tracks.length === 0) {
        return types;
    }
    const scopes = buildScopes(program);
    const graph = nameGraph(program, tracks, scopes);
    const fixed = new Set<GraphNode>();
    // A track whose type is not known well can do without a fixed type when the
    // others in its cycles have one.
    for (const least of [Sureness.Told, Sureness.Named, Sureness.Guessed]) {
        const cycles = cyclesIn(graph, fixed);
        for (const track of tracks) {
            const binding = scopes.root.bindings.get(track.name.value);
            const cycle = binding && cycles.get(binding);
            if (!cycle) {
                continue;
            }
            const { sureness, type } = new RootReader(scopes, cycle).typeOf(
                track.body,
            );
            if (sureness >= least) {
                types.set(track, tapTypeOf(type));
                fixed.add(binding);
            }
        }
    }
    return types;
}
