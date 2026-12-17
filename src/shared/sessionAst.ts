import {
    callArguments,
    isIdentifier,
    parseShoreline,
    signedNumericLiteral,
    unwrapAssertions,
    unwrapExpression,
    walkAst,
    type ShorelineNode,
} from '@shoreline/lang';
import { calledName } from '../lang/runTable/callAnchor';

export interface LocatedCall {
    call: ShorelineNode;
    anchor: number;
    end: number;
}

/**
 * Collect every call to a DSL module (either `$name(...)` or `.name(...)`) in
 * source order, ignoring optional chains.
 */
export function findModuleCalls(
    source: string,
    globalName: string,
): LocatedCall[] {
    const methodName = globalName.startsWith('$')
        ? globalName.slice(1)
        : globalName;
    const parsed = parseShoreline(source, { cache: false });
    const calls: LocatedCall[] = [];
    walkAst(parsed.program, (node) => {
        if (node.type !== 'CallExpression' || node.optional) {
            return;
        }
        if (isIdentifier(node.callee) && node.callee.name === globalName) {
            calls.push({
                anchor: node.callee.start,
                call: node,
                end: node.callee.end,
            });
        } else if (
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed
        ) {
            const called = calledName(node);
            if (called && called.name === methodName) {
                calls.push({
                    anchor: called.start,
                    call: node,
                    end: called.end,
                });
            }
        }
    });
    calls.sort((a, b) => a.anchor - b.anchor);
    return calls;
}

/** Collect every `.scope(...)` call in source order, ignoring optional chains. */
export function findScopeCalls(source: string): LocatedCall[] {
    const parsed = parseShoreline(source, { cache: false });
    const calls: LocatedCall[] = [];
    walkAst(parsed.program, (node) => {
        if (
            node.type === 'CallExpression' &&
            !node.optional &&
            node.callee.type === 'MemberExpression' &&
            !node.callee.computed
        ) {
            const called = calledName(node);
            if (called && called.name === 'scope') {
                calls.push({
                    anchor: called.start,
                    call: node,
                    end: called.end,
                });
            }
        }
    });
    calls.sort((a, b) => a.anchor - b.anchor);
    return calls;
}

/** 0-based source-order index of the module call whose callee contains `anchorOffset`. */
export function findModuleCallIndex(
    source: string,
    globalName: string,
    anchorOffset: number,
): number {
    return findModuleCalls(source, globalName).findIndex(
        (c) => anchorOffset >= c.anchor - 1 && anchorOffset <= c.end,
    );
}

/** 0-based source-order index of the `.scope(...)` call whose method name contains `anchorOffset`. */
export function findScopeCallIndex(
    source: string,
    anchorOffset: number,
): number {
    return findScopeCalls(source).findIndex(
        (c) => anchorOffset >= c.anchor - 1 && anchorOffset <= c.end,
    );
}

/** Whether `expr` constructs a `$bus(...)` (possibly wrapped in `.track()` / `.scope()`). */
export function isBusExpression(
    expr: ShorelineNode | null | undefined,
): boolean {
    let cur = expr ? unwrapExpression(unwrapAssertions(expr)) : null;
    while (cur && cur.type === 'CallExpression') {
        if (isIdentifier(cur.callee) && cur.callee.name === '$bus') {
            return true;
        }
        if (cur.callee.type === 'MemberExpression' && !cur.callee.computed) {
            const called = calledName(cur);
            if (
                called &&
                (called.name === 'track' || called.name === 'scope')
            ) {
                cur = unwrapExpression(unwrapAssertions(cur.callee.object));
                continue;
            }
        }
        break;
    }
    return false;
}

export interface PatchTempoMeta {
    tempo?: number;
    numerator?: number;
    denominator?: number;
}

/**
 * Statically extract top-level `$setTempo(bpm)` and `$setTimeSignature(num, den)`
 * numeric literals from a patch source so the Host session clock mirrors the
 * patch's tempo and meter.
 */
export function extractPatchTempoMeta(source: string): PatchTempoMeta {
    const parsed = parseShoreline(source, { cache: false });
    const meta: PatchTempoMeta = {};
    walkAst(parsed.program, (node) => {
        if (node.type !== 'CallExpression' || !isIdentifier(node.callee)) {
            return;
        }
        if (node.callee.name === '$setTempo') {
            const bpm = signedNumericLiteral(callArguments(node)[0]);
            if (
                bpm !== null &&
                Number.isFinite(bpm) &&
                bpm >= 1 &&
                bpm <= 999
            ) {
                meta.tempo = bpm;
            }
        } else if (node.callee.name === '$setTimeSignature') {
            const args = callArguments(node);
            const num = signedNumericLiteral(args[0]);
            const den = signedNumericLiteral(args[1]);
            if (
                num !== null &&
                Number.isInteger(num) &&
                num >= 1 &&
                num <= 64
            ) {
                meta.numerator = num;
            }
            if (
                den !== null &&
                Number.isInteger(den) &&
                den >= 1 &&
                den <= 64
            ) {
                meta.denominator = den;
            }
        }
    });
    return meta;
}
