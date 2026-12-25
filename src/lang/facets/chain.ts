import {
    isIdentifier,
    outerRange,
    type CallExpression,
    type ShorelineNode,
    type SourceSpan,
} from '../ast';
import { isPatternTag } from '../astLiterals';
import { dotMember, unwrapAssertions } from '../nodeQueries';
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

type Unkeyed<Step> = Step extends unknown ? Omit<Step, 'key'> : never;

/** Extracts a dotted `$namespace.fn` base callee name (e.g. `$tr808.kick` -> `tr808.kick`), or null. */
function namespaceCalleeName(callee: ShorelineNode): string | null {
    const parts: string[] = [];
    let cur: ShorelineNode = unwrapAssertions(callee);
    while (cur.type === 'MemberExpression') {
        const member = dotMember(cur);
        if (!member) {
            return null;
        }
        parts.push(member.name);
        cur = unwrapAssertions(member.object);
    }
    if (isIdentifier(cur) && cur.name.startsWith('$')) {
        parts.push(cur.name.slice(1) || '$');
        return parts.reverse().join('.');
    }
    return null;
}

function headOf(node: ShorelineNode, outer: SourceSpan): Unkeyed<ChainHead> {
    if (node.type === 'CallExpression') {
        const { callee } = node;
        const name = isIdentifier(callee)
            ? callee.name.replace(/^\$/, '') || '$'
            : namespaceCalleeName(callee);
        if (name !== null) {
            return { kind: 'call', name, node, outer };
        }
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

export function unwindChain(expr: ShorelineNode): Chain {
    const steps: Unkeyed<TailStep>[] = [];
    let node = unwrapAssertions(expr);
    let outer: SourceSpan = node;
    while (true) {
        const call = node.type === 'CallExpression' ? node : null;
        if (call && namespaceCalleeName(call.callee) !== null) {
            break;
        }
        const member = dotMember(call ? call.callee : node);
        if (!member) {
            break;
        }
        const { name, object } = member;
        const objectRange = outerRange(object);
        const dotStart = objectRange.end;
        steps.push(
            call
                ? { dotStart, kind: 'method', name, node: call }
                : { dotStart, kind: 'member', name, node },
        );
        outer = objectRange;
        node = unwrapAssertions(object);
    }
    const head = headOf(node, outer);
    const keyOf = stepKeys();
    return {
        head: { ...head, key: keyOf(head.name) },
        tail: steps
            .reverse()
            .map((step) => ({ ...step, key: keyOf(step.name) })),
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
    const cGroups = new Map<string, number[]>();
    const lGroups = new Map<string, number[]>();
    for (let ci = 0; ci < cTail.length; ci++) {
        const gKey = `${cTail[ci].kind}:${cTail[ci].name}`;
        let arr = cGroups.get(gKey);
        if (!arr) {
            arr = [];
            cGroups.set(gKey, arr);
        }
        arr.push(ci);
    }
    for (let li = 0; li < lTail.length; li++) {
        const gKey = `${lTail[li].kind}:${lTail[li].name}`;
        let arr = lGroups.get(gKey);
        if (!arr) {
            arr = [];
            lGroups.set(gKey, arr);
        }
        arr.push(li);
    }

    const cScale = Math.max(1, cTail.length - 1);
    const lScale = Math.max(1, lTail.length - 1);
    const pairs: Array<{ ci: number; li: number }> = [];
    for (const [gKey, cIdxs] of cGroups) {
        const lIdxs = lGroups.get(gKey);
        if (!lIdxs || lIdxs.length === 0) {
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
