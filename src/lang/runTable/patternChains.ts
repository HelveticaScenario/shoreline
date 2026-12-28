/**
 * The methods chained on patterns: on `` $`...` ``, `$(...)` or `$arrange(...)`,
 * or a name with a fixed value that starts from one.
 */
import type { ShorelineNode } from '../ast';
import { isGlobal, rootOf } from '../effects/values';
import { methodCall } from '../moduleNames';
import { dotMember, unwrapExpression } from '../nodeQueries';
import type { ScopeIndex } from '../scope';

/** The name each pattern method gives each of its arguments. */
const METHOD_ARGS: ReadonlyMap<string, readonly string[]> = new Map([
    ['beat', ['t', 'div']],
    ['fast', ['factor']],
    ['glide', ['g']],
    ['slow', ['factor']],
    ['struct', ['boolPattern']],
]);

/** As {@link METHOD_ARGS}, for the methods that also have alignment modes. */
const ALIGNED_METHOD_ARGS: ReadonlyMap<string, readonly string[]> = new Map([
    ['shift', ['volts']],
    ['trans', ['rhs']],
]);

const PATTERN_MAKERS = new Set(['$', '$arrange']);

/**
 * The names the arguments of `call` go by, in order, when it is a method of a
 * pattern: one above, or an aligned one with its mode (`.trans.in(rhs)`).
 */
export function patternMethodArgs(
    call: ShorelineNode,
    scopes: ScopeIndex,
): readonly string[] | null {
    const method = methodCall(call);
    if (!method) {
        return null;
    }
    const { name } = method;
    const receiver = dotMember(unwrapExpression(method.object));
    const args =
        METHOD_ARGS.get(name) ??
        ALIGNED_METHOD_ARGS.get(name) ??
        (receiver && ALIGNED_METHOD_ARGS.get(receiver.name));
    const root = rootOf(method.object, scopes);
    return args && isGlobal(root, scopes) && PATTERN_MAKERS.has(root.name)
        ? args
        : null;
}
