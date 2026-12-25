import {
    isIdentifier,
    outerRange,
    type ShorelineNode,
    type SourceSpan,
} from '../ast';
import { isPatternTag } from '../astLiterals';
import { dotMember, unwrapAssertions } from '../nodeQueries';
import { canonicalEqual } from './syntax';

/**
 * One link of a fluent chain, keyed by name and by repeats of that name. A
 * head's `outer` is its text with any cast or parentheses the steps after it
 * apply to.
 */
export type ChainStep =
    | {
          kind: 'call';
          name: string;
          key: string;
          node: ShorelineNode & {
              type: 'CallExpression';
              arguments: ShorelineNode[];
          };
          outer: SourceSpan;
      }
    | {
          kind: 'method';
          name: string;
          key: string;
          node: ShorelineNode & {
              type: 'CallExpression';
              arguments: ShorelineNode[];
          };
          object: ShorelineNode;
          dotStart: number;
      }
    | {
          kind: 'member';
          name: string;
          key: string;
          node: ShorelineNode;
          object: ShorelineNode;
          dotStart: number;
      }
    | {
          kind: 'base';
          name: string;
          key: string;
          node: ShorelineNode;
          outer: SourceSpan;
      };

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

type RawChainStep =
    | Omit<Extract<ChainStep, { kind: 'call' }>, 'key'>
    | Omit<Extract<ChainStep, { kind: 'method' }>, 'key'>
    | Omit<Extract<ChainStep, { kind: 'member' }>, 'key'>
    | Omit<Extract<ChainStep, { kind: 'base' }>, 'key'>;

function assignChainKeys(rawSteps: RawChainStep[]): ChainStep[] {
    const counts = new Map<string, number>();
    return rawSteps.map((step) => {
        const prev = counts.get(step.name) ?? 0;
        const next = prev + 1;
        counts.set(step.name, next);
        const key = next === 1 ? step.name : `${step.name}@${next}`;
        return { ...step, key } as ChainStep;
    });
}

export function unwindChain(expr: ShorelineNode): ChainStep[] {
    const raw: RawChainStep[] = [];
    let cur: ShorelineNode = unwrapAssertions(expr);
    let outer: SourceSpan = cur;
    while (true) {
        if (cur.type === 'CallExpression') {
            const call = cur as ShorelineNode & {
                type: 'CallExpression';
                callee: ShorelineNode;
                arguments: ShorelineNode[];
            };
            const ns = namespaceCalleeName(call.callee);
            if (ns !== null) {
                raw.push({ kind: 'call', name: ns, node: call, outer });
                break;
            }
            const member = dotMember(call.callee);
            if (member) {
                raw.push({
                    dotStart: outerRange(member.object).end,
                    kind: 'method',
                    name: member.name,
                    node: call,
                    object: member.object,
                });
                outer = outerRange(member.object);
                cur = unwrapAssertions(member.object);
                continue;
            }
            if (isIdentifier(call.callee)) {
                raw.push({
                    kind: 'call',
                    name: call.callee.name.replace(/^\$/, '') || '$',
                    node: call,
                    outer,
                });
                break;
            }
            raw.push({ kind: 'base', name: call.type, node: call, outer });
            break;
        }
        const member = dotMember(cur);
        if (member) {
            raw.push({
                dotStart: outerRange(member.object).end,
                kind: 'member',
                name: member.name,
                node: cur,
                object: member.object,
            });
            outer = outerRange(member.object);
            cur = unwrapAssertions(member.object);
            continue;
        }
        if (cur.type === 'TaggedTemplateExpression' && isPatternTag(cur)) {
            raw.push({ kind: 'base', name: 'pattern', node: cur, outer });
            break;
        }
        raw.push({ kind: 'base', name: cur.type, node: cur, outer });
        break;
    }
    raw.reverse();
    return assignChainKeys(raw);
}

export type TailStep = Extract<ChainStep, { kind: 'method' | 'member' }>;

export function isTailStep(step: ChainStep): step is TailStep {
    return step.kind === 'method' || step.kind === 'member';
}

export function tailStepsEqualOwn(cStep: TailStep, lStep: TailStep): boolean {
    if (cStep.kind !== lStep.kind || cStep.name !== lStep.name) {
        return false;
    }
    if (cStep.kind === 'member') {
        return true;
    }
    const cArgs = cStep.node.arguments;
    const lArgs = (lStep as Extract<ChainStep, { kind: 'method' }>).node
        .arguments;
    if (cArgs.length !== lArgs.length) {
        return false;
    }
    for (let i = 0; i < cArgs.length; i++) {
        if (!canonicalEqual(cArgs[i], lArgs[i])) {
            return false;
        }
    }
    return true;
}

export function headsAlign(c0: ChainStep, l0: ChainStep): boolean {
    if (c0.kind !== l0.kind || c0.name !== l0.name) {
        return false;
    }
    if (c0.kind === 'base' && c0.node.type !== l0.node.type) {
        return false;
    }
    return true;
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
                    (tailStepsEqualOwn(cTail[ci], lTail[li])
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
