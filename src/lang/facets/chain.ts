import {
    isIdentifier,
    outerRange,
    type CallExpression,
    type ShorelineNode,
    type SourceSpan,
} from '../ast';
import { isPatternTag } from '../astLiterals';
import { namePath } from '../moduleNames';
import { dotMember, unwrapAssertions } from '../nodeQueries';
import {
    MODULE_GROUPS,
    type FacetParamResolver,
    type ParamNames,
} from './params';
import { canonicalEqual } from './syntax';

/**
 * What a chain starts from. Its `outer` is its text with any cast or
 * parentheses the steps after it apply to.
 */
export type ChainHead =
    | {
          kind: 'call';
          name: string;
          key: string;
          params: ParamNames;
          node: CallExpression;
          outer: SourceSpan;
      }
    | {
          kind: 'base';
          name: string;
          key: string;
          node: ShorelineNode;
          outer: SourceSpan;
      };

/** A link of a chain after its head. What it applies to ends at `dotStart`. */
export type TailStep =
    | {
          kind: 'method';
          name: string;
          key: string;
          params: ParamNames;
          node: CallExpression;
          dotStart: number;
      }
    | {
          kind: 'member';
          name: string;
          key: string;
          node: ShorelineNode;
          dotStart: number;
      };

export type CallStep = Extract<ChainHead | TailStep, { node: CallExpression }>;

/** A fluent chain, each step keyed by its name and by repeats of that name. */
export interface Chain {
    readonly head: ChainHead;
    readonly tail: readonly TailStep[];
}

type Without<Step, Key extends PropertyKey> = Step extends unknown
    ? Omit<Step, Key>
    : never;

/** A step before what is around it tells its key and parameters. */
type Link = Without<TailStep, 'key' | 'params'>;

/** A function that a call names, or a method and the object it is of. */
interface Called {
    readonly name: string;
    readonly object: ShorelineNode | null;
}

/** What starts a path of names that is a signal's, and no function's. */
const SIGNAL_PATH = /^\$(clock|input|inputMono|v\.time)\./;

/**
 * What `callee` calls, a function without its `$`. A path of names that is no
 * known function ends in a known method, as `$clock._barTrigger.clockDivider`
 * and `osc.mi.chorus` do. One that ends in no known name, as while it is typed,
 * is a function in the group its `$` name starts, or else a method.
 */
function calledBy(
    callee: ShorelineNode,
    paramsOf: FacetParamResolver,
): Called | null {
    const { methods, path, root } = namePath(callee);
    const full = isIdentifier(root) ? [root.name, path].join(path && '.') : '';
    const isFunction =
        !path || (full.startsWith('$') && !SIGNAL_PATH.test(full));
    const direct =
        full && isFunction
            ? { name: full.replace(/^\$(?=.)/, ''), object: null }
            : null;
    if (direct && (!path || paramsOf(direct.name, 'none'))) {
        return direct;
    }
    const known = methods.findLast(
        ({ name }) => paramsOf(name, 'signal') ?? paramsOf(name, 'video'),
    );
    const grouped = methods.find(({ name }) =>
        MODULE_GROUPS.has(name.split('.', 1)[0]),
    );
    return known ?? direct ?? grouped ?? methods.at(0) ?? null;
}

function headOf(
    node: ShorelineNode,
    outer: SourceSpan,
    called: Called | null,
    paramsOf: FacetParamResolver,
): Without<ChainHead, 'key'> {
    if (node.type === 'CallExpression' && called) {
        const { name } = called;
        // A patch's own function may have the name of one of the DSL's.
        const { root } = namePath(node.callee);
        const isDsl = isIdentifier(root) && root.name.startsWith('$');
        const params = (isDsl && paramsOf(name, 'none')) || [];
        return { kind: 'call', name, node, outer, params };
    }
    const isPattern =
        node.type === 'TaggedTemplateExpression' && isPatternTag(node);
    const name = isPattern ? 'pattern' : node.type;
    return { kind: 'base', name, node, outer };
}

/** Names the steps of a chain in order: `lpf`, and `lpf@2` for its next `lpf`. */
function stepKeys(): (name: string) => string {
    const counts = new Map<string, number>();
    return (name) => {
        const count = (counts.get(name) ?? 0) + 1;
        counts.set(name, count);
        return count === 1 ? name : `${name}@${count}`;
    };
}

/** Whether the function `name` gives a video signal. */
const givesVideo = (name: string) =>
    name === 'scopeXY' ||
    (name.startsWith('v.') && !/^v\.(toCV|buffer)$/.test(name));

/** Whether the method `name` gives a video signal, whatever it is called on. */
const isVideoMethod = (name: string) => name === 'read' || name === 'write';

/** Whether the member `name` of a video signal is an audio signal. */
const isAudioOfVideo = (name: string) =>
    name === 'toCV' || name === 'audio' || name.startsWith('_');

/** What a method is called on: a signal of either kind, or plain JavaScript. */
type Receiver = 'signal' | 'video' | 'either' | 'script';

/** Values that are never signals. */
const SCRIPT_VALUES: ReadonlySet<string> = new Set([
    'ArrayExpression',
    'ArrowFunctionExpression',
    'Literal',
    'NewExpression',
    'ObjectExpression',
    'TemplateLiteral',
]);

/** Whether a string or a list has a method `name` of its own. */
const isScriptMethod = (name: string) =>
    name in String.prototype || name in Array.prototype;

/** What a chain starts from, as far as its start tells. */
function startOf({ kind, name, node }: Without<ChainHead, 'key'>): Receiver {
    const root = kind === 'call' ? namePath(node.callee).root : node;
    const start = isIdentifier(root) ? root.name : '';
    if (start === 'Math' || SCRIPT_VALUES.has(node.type)) {
        return 'script';
    }
    if (name === 'pattern') {
        return 'signal';
    }
    if (!start.startsWith('$')) {
        return 'either';
    }
    const isVideo = kind === 'call' ? givesVideo(name) : start === '$v';
    return isVideo ? 'video' : 'signal';
}

/** The names that two lists of parameters have in common, by place. */
const commonNames = (some: ParamNames, others: ParamNames): ParamNames =>
    some.map((name, i) => (name === others[i] ? name : ''));

/**
 * Tells the parameters of each method of a chain in order. Signals and video
 * signals have methods of one name, `scale`, that take different ones. Which of
 * them a name of the patch's is shows in the first method that only one has.
 */
function methodParams(
    head: Without<ChainHead, 'key'>,
    links: readonly Link[],
    paramsOf: FacetParamResolver,
): (step: Link) => ParamNames {
    const namesOf = ({ kind, name }: Link) => {
        const isMethod = kind === 'method';
        const signal = isMethod ? paramsOf(name, 'signal') : undefined;
        const video = isMethod ? paramsOf(name, 'video') : undefined;
        const only: Receiver | null =
            signal && !video ? 'signal' : video && !signal ? 'video' : null;
        return { only, signal, video };
    };
    let on = startOf(head);
    if (on === 'either') {
        // An output is an audio signal, whatever it is of.
        const output = links.findIndex(({ name }) => name.startsWith('_'));
        on =
            links
                .slice(0, output === -1 ? undefined : output)
                .filter(({ name }) => !isScriptMethod(name))
                .map((link) => namesOf(link).only)
                .find((only) => only !== null) ?? on;
    }
    return (link) => {
        const { name } = link;
        if (on === 'script' || (on === 'either' && isScriptMethod(name))) {
            return [];
        }
        const { only, signal = [], video = [] } = namesOf(link);
        on = only ?? on;
        const params =
            on === 'either'
                ? commonNames(signal, video)
                : on === 'video'
                  ? video
                  : signal;
        if (isVideoMethod(name)) {
            on = 'video';
        } else if (isAudioOfVideo(name)) {
            on = 'signal';
        }
        return params;
    };
}

/** Takes a fluent chain apart. */
export function unwindChain(
    expr: ShorelineNode,
    paramsOf: FacetParamResolver,
): Chain {
    const links: Link[] = [];
    let node = unwrapAssertions(expr);
    let outer: SourceSpan = node;
    let called: Called | null;
    while (true) {
        const call = node.type === 'CallExpression' ? node : null;
        called = call ? calledBy(call.callee, paramsOf) : dotMember(node);
        if (!called?.object) {
            break;
        }
        const { name, object } = called;
        const objectRange = outerRange(object);
        const dotStart = objectRange.end;
        links.push(
            call
                ? { dotStart, kind: 'method', name, node: call }
                : { dotStart, kind: 'member', name, node },
        );
        outer = objectRange;
        node = unwrapAssertions(object);
    }
    const head = headOf(node, outer, called, paramsOf);
    const keyOf = stepKeys();
    const tail = links.reverse();
    const paramsAt = methodParams(head, tail, paramsOf);
    return {
        head: { ...head, key: keyOf(head.name) },
        tail: tail.map((link) => ({
            ...link,
            key: keyOf(link.name),
            params: paramsAt(link),
        })),
    };
}

/** Whether two steps of one kind and name have the same arguments. */
function haveSameArguments(cStep: TailStep, lStep: TailStep): boolean {
    if (cStep.kind !== 'method' || lStep.kind !== 'method') {
        return true;
    }
    const cArgs = cStep.node.arguments;
    const lArgs = lStep.node.arguments;
    return (
        cArgs.length === lArgs.length &&
        cArgs.every((cArg, i) => canonicalEqual(cArg, lArgs[i]))
    );
}

/**
 * Pairs chain tail steps (`method` / `member`) by `(kind, name)`.
 * When duplicate module names exist (e.g. two `.lpf()`), uses monotonic DP
 * maximizing exact argument matches while breaking ties by normalized position
 * distance so editing one duplicate never inverts pairing with the other.
 */
export function pairChainTails(
    cTail: readonly TailStep[],
    lTail: readonly TailStep[],
): Array<{ ci: number; li: number }> {
    const groupsOf = (tail: readonly TailStep[]) =>
        Map.groupBy(tail.keys(), (i) => `${tail[i].kind}:${tail[i].name}`);
    const cGroups = groupsOf(cTail);
    const lGroups = groupsOf(lTail);

    const cScale = Math.max(1, cTail.length - 1);
    const lScale = Math.max(1, lTail.length - 1);
    const pairs: Array<{ ci: number; li: number }> = [];
    for (const [gKey, cIdxs] of cGroups) {
        const lIdxs = lGroups.get(gKey);
        if (!lIdxs) {
            continue;
        }
        if (cIdxs.length === 1 && lIdxs.length === 1) {
            pairs.push({ ci: cIdxs[0], li: lIdxs[0] });
            continue;
        }
        const m = cIdxs.length;
        const n = lIdxs.length;
        // 2D weighted LCS: PAIR_BONUS forces maximum cardinality `min(m, n)`,
        // then maximizes `exactMatches * EXACT_BONUS - normalizedPositionDistance`.
        const PAIR_BONUS = 1e8;
        const EXACT_BONUS = 1e3;
        const dp: number[][] = Array.from({ length: m + 1 }, () =>
            new Array<number>(n + 1).fill(0),
        );
        const choice: Uint8Array[] = Array.from(
            { length: m },
            () => new Uint8Array(n),
        );
        for (let i = m - 1; i >= 0; i--) {
            for (let j = n - 1; j >= 0; j--) {
                const ci = cIdxs[i];
                const li = lIdxs[j];
                const pairScore =
                    dp[i + 1][j + 1] +
                    PAIR_BONUS +
                    (haveSameArguments(cTail[ci], lTail[li])
                        ? EXACT_BONUS
                        : 0) -
                    Math.abs(ci / cScale - li / lScale);
                const skipC = dp[i + 1][j];
                const skipL = dp[i][j + 1];
                if (pairScore >= skipC && pairScore >= skipL) {
                    dp[i][j] = pairScore;
                    choice[i][j] = 1;
                } else if (skipC >= skipL) {
                    dp[i][j] = skipC;
                    choice[i][j] = 2;
                } else {
                    dp[i][j] = skipL;
                    choice[i][j] = 3;
                }
            }
        }
        let i = 0;
        let j = 0;
        while (i < m && j < n) {
            const c = choice[i][j];
            if (c === 1) {
                pairs.push({ ci: cIdxs[i], li: lIdxs[j] });
                i += 1;
                j += 1;
            } else if (c === 2) {
                i += 1;
            } else {
                j += 1;
            }
        }
    }
    pairs.sort((a, b) => a.li - b.li);
    return pairs;
}
