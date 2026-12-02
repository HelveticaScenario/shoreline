/**
 * The literal arguments control calls must have. The control panel shows a
 * buffer's controls before its patch is evaluated, reading them from the
 * source, and rewrites their literals in place; a control whose arguments
 * are not literals could not be shown or edited, so evaluation rejects it.
 */
import {
    booleanLiteral,
    isNode,
    LineIndex,
    negatableNumber,
    propertyName,
    stringLiteral,
    type ShorelineNode,
} from '@shoreline/lang';
import type { ControlKind } from '../../shared/dsl/controlCalls';
import { lineColumn } from './astPosition';

function at(node: ShorelineNode, lines: LineIndex): string {
    const { line, column } = lineColumn(lines, node.start);
    return `at line ${line}, column ${column}`;
}

/** The control panel keys widgets by label, so it must be statically known. */
function requireStringLiteralLabel(
    kind: ControlKind,
    args: readonly ShorelineNode[],
    lines: LineIndex,
): void {
    if (args.length >= 1 && stringLiteral(args[0], true) === null) {
        throw new Error(
            `${kind}() label (argument 1) must be a string literal ${at(args[0], lines)}`,
        );
    }
}

function isSliderLiteral(node: ShorelineNode): boolean {
    return stringLiteral(node, true) !== null || negatableNumber(node) !== null;
}

/** Throw unless the arguments of control call `call` are literals the
 *  control panel can read and rewrite. */
export function validateControlCall(
    call: ShorelineNode,
    kind: ControlKind,
    lines: LineIndex,
): void {
    const args = (Array.isArray(call.arguments) ? call.arguments : []).filter(
        (a): a is ShorelineNode => isNode(a),
    );
    requireStringLiteralLabel(kind, args, lines);
    if (kind === '$slider') {
        const names = ['value', 'min', 'max'];
        for (let i = 1; i < Math.min(args.length, 4); i++) {
            if (!isSliderLiteral(args[i])) {
                throw new Error(
                    `$slider() ${names[i - 1]} (argument ${i + 1}) must be a numeric or string literal ${at(args[i], lines)}`,
                );
            }
        }
    } else if (kind === '$toggleBtn') {
        if (args.length >= 2 && booleanLiteral(args[1]) === null) {
            throw new Error(
                `$toggleBtn() initial state (argument 2) must be a true or false literal ${at(args[1], lines)}`,
            );
        }
    } else if (kind === '$cGroup') {
        const params = args[1];
        const props =
            params &&
            params.type === 'ObjectExpression' &&
            Array.isArray(params.properties)
                ? params.properties.filter((p): p is ShorelineNode => isNode(p))
                : [];
        const collapsed = props.find((p) => propertyName(p) === 'collapsed');
        const value =
            collapsed &&
            collapsed.type === 'Property' &&
            collapsed.kind === 'init' &&
            collapsed.method !== true &&
            collapsed.shorthand !== true &&
            isNode(collapsed.value)
                ? booleanLiteral(collapsed.value)
                : null;
        if (collapsed && value === null) {
            throw new Error(
                `$cGroup() collapsed must be a true or false literal ${at(collapsed, lines)}`,
            );
        }
    }
}
