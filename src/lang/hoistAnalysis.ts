import {
    isInlineBindingExpression,
    isNode,
    isTrackStatement,
    outerRange,
    type InlineBindingExpression,
    type Program,
    type ShorelineNode,
} from './ast';
import { isFunction, isListed, LOOP_TYPES } from './nodeQueries';
import { oncePer } from './oncePer';
import { maySkipValue, suspends } from './runOrder';
import { walkAst, type AncestorStep } from './walk';

export const BINDING_MESSAGES = {
    NOT_A_NAME: '`:=` binds a name: write `name := value`.',
    UNSUPPORTED_IN_DECLARATION:
        'Inline bindings (`:=`) are not supported in a top-level `enum`, or in a top-level `class` outside its methods. Name the value with a `const` before it.',
    UNSUPPORTED_IN_LOOP_HEAD:
        "Inline bindings (`:=`) are not supported in a loop's condition or update yet.",
    UNSUPPORTED_IN_SIGNATURE:
        "Inline bindings (`:=`) are not supported in a parameter's default or a class field yet.",
    UNSUPPORTED_IN_SUSPENDING_BRANCH:
        'Inline bindings (`:=`) are not supported in a branch of `?:`, `&&`, `||`, `??` or `?.` that uses `await` or `yield` yet.',
} as const;

/** Statements that braces can go around: any `let` or `const` in them is their own. */
const DECLARES_NOTHING: ReadonlySet<string> = new Set([
    'ForInStatement',
    'ForOfStatement',
    'ForStatement',
    'IfStatement',
    'SwitchStatement',
    'ThrowStatement',
]);

/** The code a `:=` name's declaration goes before or around. */
export interface HoistTarget {
    kind: 'statement' | 'braceless' | 'arrow' | 'branch';
    /** The text to replace: a value's parentheses belong to it. */
    start: number;
    end: number;
    node: ShorelineNode;
}

export interface AnalyzedBinding {
    node: InlineBindingExpression;
    name: string;
    nameStart: number;
    nameEnd: number;
    typeSpan: { start: number; end: number } | null;
    hoist: HoistTarget;
}

function targetOf(kind: HoistTarget['kind'], node: ShorelineNode): HoistTarget {
    return { ...outerRange(node), kind, node };
}

export type HoistResolution = { target: HoistTarget } | { error: string };

/**
 * Whether the `ancestors` above index `below` lead from the `id` of a
 * top-level declarator (`const { a = ... } = ...`) without entering a function.
 */
function inTopLevelPattern(
    ancestors: readonly Readonly<AncestorStep>[],
    below: number,
): boolean {
    for (let j = below - 1; j >= 0; j--) {
        const { childKey, node } = ancestors[j];
        if (isFunction(node)) {
            return false;
        }
        if (node.type === 'VariableDeclarator') {
            return (
                childKey === 'id' && ancestors[j - 2]?.node.type === 'Program'
            );
        }
    }
    return false;
}

/**
 * Determines where code at `binding` hoists a `let` declaration to,
 * or returns a Shoreline diagnostic message if the position is unsupported.
 */
export function resolveHoistTarget(
    binding: ShorelineNode,
    ancestors: readonly Readonly<AncestorStep>[],
    allowTopLevel = false,
): HoistResolution {
    let child: ShorelineNode = binding;
    for (let i = ancestors.length - 1; i >= 0; i--) {
        const { node: parent, childKey } = ancestors[i];

        if (parent.type === 'PropertyDefinition' && childKey === 'value') {
            return { error: BINDING_MESSAGES.UNSUPPORTED_IN_SIGNATURE };
        }
        if (isFunction(parent) && childKey === 'params') {
            return { error: BINDING_MESSAGES.UNSUPPORTED_IN_SIGNATURE };
        }

        if (
            (parent.type === 'WhileStatement' ||
                parent.type === 'DoWhileStatement' ||
                parent.type === 'ForStatement') &&
            (childKey === 'test' || childKey === 'update')
        ) {
            return { error: BINDING_MESSAGES.UNSUPPORTED_IN_LOOP_HEAD };
        }

        if (maySkipValue(ancestors[i])) {
            if (suspends(child)) {
                return {
                    error: BINDING_MESSAGES.UNSUPPORTED_IN_SUSPENDING_BRANCH,
                };
            }
            const value =
                child.type === 'SpreadElement' && isNode(child.argument)
                    ? child.argument
                    : child;
            return { target: targetOf('branch', value) };
        }

        if (
            parent.type === 'ArrowFunctionExpression' &&
            childKey === 'body' &&
            child.type !== 'BlockStatement'
        ) {
            return { target: targetOf('arrow', child) };
        }

        const isBracelessBody =
            ((parent.type === 'IfStatement' &&
                (childKey === 'consequent' || childKey === 'alternate')) ||
                (LOOP_TYPES.has(parent.type) && childKey === 'body')) &&
            child.type !== 'BlockStatement';

        if (isBracelessBody) {
            return { target: targetOf('braceless', child) };
        }

        // `:=` never hoists into the top-level scope: an inline binding inside
        // a track body, top-level `const` initializer or destructuring
        // default, or top-level call stays scoped to that expression via an
        // IIFE, and one in the head of an `if`, loop or `switch` to that
        // statement. Extract-constant callers pass `allowTopLevel = true` so
        // extracted constants can hoist to Program.
        if (!allowTopLevel) {
            if (childKey === 'body' && isTrackStatement(parent)) {
                return { target: targetOf('branch', child) };
            }
            if (
                childKey === 'init' &&
                parent.type === 'VariableDeclarator' &&
                ancestors[i - 2]?.node.type === 'Program'
            ) {
                return { target: targetOf('branch', child) };
            }
            if (
                childKey === 'right' &&
                parent.type === 'AssignmentPattern' &&
                inTopLevelPattern(ancestors, i)
            ) {
                return { target: targetOf('branch', child) };
            }
            if (
                childKey === 'expression' &&
                parent.type === 'ExpressionStatement' &&
                ancestors[i - 1]?.node.type === 'Program'
            ) {
                return { target: targetOf('branch', child) };
            }
        }

        if (isListed(ancestors[i])) {
            if (!allowTopLevel && parent.type === 'Program') {
                return DECLARES_NOTHING.has(child.type)
                    ? { target: targetOf('braceless', child) }
                    : { error: BINDING_MESSAGES.UNSUPPORTED_IN_DECLARATION };
            }
            return { target: targetOf('statement', child) };
        }

        child = parent;
    }

    return { error: BINDING_MESSAGES.UNSUPPORTED_IN_SIGNATURE };
}

/** Every `:=` in `program`, and where its name is declared. */
export const hoistsIn = oncePer((program: Program) => {
    const found = new Map<InlineBindingExpression, HoistResolution>();
    walkAst(program, (node, _parent, _key, path) => {
        if (isInlineBindingExpression(node)) {
            found.set(node, resolveHoistTarget(node, path, false));
        }
    });
    return found;
});
