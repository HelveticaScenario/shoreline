import {
    GROUP_ARG_INDEX,
    booleanLiteral,
    callArguments,
    isGlobal,
    isIdentifier,
    isNode,
    type CallExpression,
    type ControlCall,
    type ScopeIndex,
    type ShorelineNode,
} from '@shoreline/lang';
import { asLiteral } from './callNodes';
import type { ParamLiteral } from './controlChoices';
import { replacement, type ControlFix } from './controlFix';

/** Calls that only lift a value into a signal; a control can replace one
 *  holding a single literal outright. */
const SIGNAL_LIFTS = new Set(['$c', '$signal']);

/** `node` as a `$c`/`$signal` call holding just one literal. */
export function singleLiteralSignal(
    node: ShorelineNode,
    source: string,
    scopes: ScopeIndex,
): { call: CallExpression; literal: ParamLiteral } | null {
    const args = callArguments(node);
    if (
        node.type !== 'CallExpression' ||
        !isGlobal(node.callee, scopes) ||
        !SIGNAL_LIFTS.has(node.callee.name) ||
        args.length !== 1
    ) {
        return null;
    }
    const literal = asLiteral(args[0], source);
    return literal ? { call: node, literal } : null;
}

/** A single-literal `$c`/`$signal` call as a title shows it: callee and
 *  literal, without the call's spacing or comments. */
export function liftText(
    { callee }: CallExpression,
    { text }: ParamLiteral,
): string {
    const name = isIdentifier(callee) ? callee.name : '';
    return `${name}(${text.length <= 16 ? text : '…'})`;
}

/**
 * The fixes that turn the control call at the cursor into something else: a
 * slider into a `$c` of its value as written, a button into a toggle and back.
 * A slider's `.range(outMin, outMax)` maps from its own min and max where a
 * `$c`'s takes the input range too, and calls the swap leaves behind are the
 * user's to adjust.
 */
export function swapFixes(
    { call, kind }: ControlCall,
    source: string,
): ControlFix[] {
    const args = callArguments(call);
    if (args.some((a) => a.type === 'SpreadElement')) {
        return [];
    }
    const text = (node: ShorelineNode) => source.slice(node.start, node.end);
    const [label] = args;
    switch (kind) {
        case '$slider': {
            const value = isNode(args[1]) && asLiteral(args[1], source);
            return value
                ? [
                      replacement(
                          call,
                          `$c(${value.text})`,
                          `Replace $slider with $c(${value.text})`,
                      ),
                  ]
                : [];
        }
        case '$btn': {
            const group = args[GROUP_ARG_INDEX.$btn];
            const rest = group ? `, ${text(group)}` : '';
            return label
                ? [
                      replacement(
                          call,
                          `$toggleBtn(${text(label)}, false${rest})`,
                          'Replace $btn with $toggleBtn',
                      ),
                  ]
                : [];
        }
        case '$toggleBtn': {
            const group = args[GROUP_ARG_INDEX.$toggleBtn];
            const rest = group ? `, ${text(group)}` : '';
            return label && booleanLiteral(args[1]) !== null
                ? [
                      replacement(
                          call,
                          `$btn(${text(label)}${rest})`,
                          'Replace $toggleBtn with $btn',
                      ),
                  ]
                : [];
        }
        default:
            return [];
    }
}
