/**
 * Recognising mini-notation pattern calls in the source: `$(...)`,
 * `` $`...` ``, `$arrange(...)`, and the chains built on them, followed
 * through `const` bindings.
 */
import {
    constInitializerOf,
    isIdentifier,
    isNode,
    isPatternTag,
    type Program,
    type ShorelineNode,
} from '@shoreline/lang';
import { ALIGNMENT_MODES } from './alignmentModes';

/** Pattern methods whose argument spans are recorded. */
export type PatternMethodName = 'fast' | 'slow' | 'struct' | 'beat' | 'glide';

/** The argument names each pattern method looks its spans up by, in
 *  positional order. */
export const PATTERN_METHOD_ARGS: Record<
    PatternMethodName,
    ReadonlyArray<string>
> = {
    beat: ['t', 'div'],
    fast: ['factor'],
    glide: ['g'],
    slow: ['factor'],
    struct: ['boolPattern'],
};

const ALIGNMENTS: ReadonlySet<string> = new Set(ALIGNMENT_MODES);

type PatternRoot = '$' | '$arrange';

/**
 * The pattern builder a method chain starts from, walking back through
 * chain links and `const` hops (a visited set guards circular consts), or
 * null when the chain does not start at one.
 */
function chainRoot(program: Program, node: ShorelineNode): PatternRoot | null {
    const visited = new Set<string>();
    let n: ShorelineNode = node;
    for (;;) {
        if (n.type === 'TaggedTemplateExpression') {
            return isPatternTag(n) ? '$' : null;
        }
        if (n.type === 'CallExpression' && isNode(n.callee)) {
            const callee = n.callee;
            if (isIdentifier(callee)) {
                return callee.name === '$' || callee.name === '$arrange'
                    ? callee.name
                    : null;
            }
            if (
                callee.type !== 'MemberExpression' ||
                callee.computed !== false ||
                !isNode(callee.object)
            ) {
                return null;
            }
            n = callee.object;
        } else if (
            n.type === 'MemberExpression' &&
            n.computed === false &&
            isNode(n.object)
        ) {
            n = n.object;
        } else if (isIdentifier(n)) {
            const init = constInitializerOf(program, n);
            if (!init || visited.has(n.name)) {
                return null;
            }
            visited.add(n.name);
            n = init;
        } else {
            return null;
        }
    }
}

/**
 * A `.trans(rhs)` link, or one with a mode (`.trans.in(rhs)`,
 * `.trans.squeeze(rhs)`, …), on a pattern chain.
 */
export function isTransCall(program: Program, call: ShorelineNode): boolean {
    const callee = call.callee;
    if (
        !isNode(callee) ||
        callee.type !== 'MemberExpression' ||
        callee.computed !== false ||
        !isIdentifier(callee.property) ||
        !isNode(callee.object)
    ) {
        return false;
    }
    let receiver = callee.object;
    if (ALIGNMENTS.has(callee.property.name)) {
        if (
            receiver.type !== 'MemberExpression' ||
            receiver.computed !== false ||
            !isIdentifier(receiver.property) ||
            receiver.property.name !== 'trans' ||
            !isNode(receiver.object)
        ) {
            return false;
        }
        receiver = receiver.object;
    } else if (callee.property.name !== 'trans') {
        return false;
    }
    return chainRoot(program, receiver) !== null;
}

/** The pattern method a `.fast(…)`, `.slow(…)`, `.struct(…)`, `.beat(…)` or
 *  `.glide(…)` call on any pattern chain names, or null. */
export function patternMethodCallName(
    program: Program,
    call: ShorelineNode,
): PatternMethodName | null {
    const callee = call.callee;
    if (
        !isNode(callee) ||
        callee.type !== 'MemberExpression' ||
        callee.computed !== false ||
        !isIdentifier(callee.property) ||
        !isNode(callee.object)
    ) {
        return null;
    }
    const name = callee.property.name;
    if (!Object.hasOwn(PATTERN_METHOD_ARGS, name)) {
        return null;
    }
    return chainRoot(program, callee.object) !== null
        ? (name as PatternMethodName)
        : null;
}
