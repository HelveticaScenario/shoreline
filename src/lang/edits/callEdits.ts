/** Finding a module call by its callee's offset, and editing its config. */
import type { ShorelineNode } from '../ast';
import { callArguments } from '../astLiterals';
import type { PatchDialect } from '../dialect';
import { parseShoreline, type ParseResult } from '../parser';
import { calledName } from '../runTable/callAnchor';
import { nodesAround } from '../walk';
import {
    appendObjectArgument,
    appendObjectProperty,
    type CodeStyle,
    type ListEdit,
} from './listEdits';
import { strictNode } from './strictParse';

/**
 * The call of module `name` whose callee starts at `anchor`: `name` itself,
 * or the method of a `.method(...)` chain, `name` without its `$`.
 */
function findCallAt(
    parsed: ParseResult,
    anchor: number,
    name: string,
): ShorelineNode | null {
    const span = { end: anchor, start: anchor };
    const around = nodesAround(parsed.program, span, { touching: true });
    const found = around.find(({ node }) => {
        const called = node.type === 'CallExpression' && calledName(node);
        return (
            called &&
            called.start === anchor &&
            called.name === (called === node.callee ? name : name.slice(1))
        );
    });
    return found?.node ?? null;
}

type FoundCall =
    | { ok: true; parsed: ParseResult; call: ShorelineNode }
    | { ok: false; reason: 'stale' | 'unsupported' };

/** The call `findCallAt` finds in `source`, as the strict parser reads it. */
export function locateCall(
    source: string,
    anchor: number,
    name: string,
    dialect?: PatchDialect,
): FoundCall {
    const patch = parseShoreline(source, { dialect });
    const found = findCallAt(patch, anchor, name);
    if (!found) {
        return { ok: false, reason: 'stale' };
    }
    const strict = strictNode(patch, found);
    return strict
        ? { call: strict.node, ok: true, parsed: strict.parsed }
        : { ok: false, reason: 'unsupported' };
}

/**
 * Where a module call's config goes: after its `positionals`, less the one
 * a chain call's receiver fills (`sig.eq({...})`).
 */
function configSlot(call: ShorelineNode, positionals: number): number {
    return 'callee' in call && call.callee.type === 'MemberExpression'
        ? positionals - 1
        : positionals;
}

/** The call's config, when it is an object literal. */
export function configOf(
    call: ShorelineNode,
    positionals: number,
): ShorelineNode | null {
    const arg = callArguments(call).at(configSlot(call, positionals));
    return arg?.type === 'ObjectExpression' ? arg : null;
}

/**
 * Add `prop` to the call's config, writing a config when the call has none.
 * Null when the config is not an object literal, or positionals are missing.
 */
export function addConfigProperty(
    parsed: ParseResult,
    call: ShorelineNode,
    positionals: number,
    prop: string,
    layout: CodeStyle,
): ListEdit | null {
    const slot = configSlot(call, positionals);
    if (callArguments(call).length === slot) {
        return appendObjectArgument(parsed, call, prop, layout);
    }
    const config = configOf(call, positionals);
    return config ? appendObjectProperty(parsed, config, prop, layout) : null;
}
