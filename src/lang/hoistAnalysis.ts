import {
    walkAst,
    type InlineBindingExpression,
    type ShorelineNode,
} from './ast';

export const BINDING_MESSAGES = {
    NOT_A_NAME: '`:=` binds a name: write `name := value`.',
    UNSUPPORTED_IN_LOOP_HEAD:
        "Inline bindings (`:=`) are not supported in a loop's condition or update yet.",
    UNSUPPORTED_IN_SIGNATURE:
        "Inline bindings (`:=`) are not supported in a parameter's default or a class field yet.",
    UNSUPPORTED_IN_SUSPENDING_BRANCH:
        'Inline bindings (`:=`) are not supported in a branch of `?:`, `&&`, `||`, `??` or `?.` that uses `await` or `yield` yet.',
} as const;

export interface HoistTarget {
    kind: 'statement' | 'braceless' | 'arrow' | 'branch';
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

export interface AncestorStep {
    node: ShorelineNode;
    childKey: string;
}

export const FUNCTION_TYPES = new Set([
    'FunctionDeclaration',
    'FunctionExpression',
    'ArrowFunctionExpression',
]);

const LOOP_TYPES = new Set([
    'ForStatement',
    'ForInStatement',
    'ForOfStatement',
    'WhileStatement',
    'DoWhileStatement',
]);

const STATEMENT_CONTAINER_TYPES = new Set([
    'Program',
    'BlockStatement',
    'SwitchCase',
    'StaticBlock',
]);

function containsSuspend(root: ShorelineNode): boolean {
    let found = false;
    walkAst(root, (node) => {
        if (found) {
            return false;
        }
        if (node !== root && FUNCTION_TYPES.has(node.type)) {
            return false;
        }
        if (
            node.type === 'AwaitExpression' ||
            node.type === 'YieldExpression'
        ) {
            found = true;
            return false;
        }
    });
    return found;
}

/**
 * Determines where an `InlineBindingExpression` hoists its `let` declaration,
 * or returns a Shoreline diagnostic message if the position is unsupported.
 */
export function resolveHoistTarget(
    binding: InlineBindingExpression,
    ancestors: readonly AncestorStep[],
): { target: HoistTarget } | { error: string } {
    let child: ShorelineNode = binding;
    for (let i = ancestors.length - 1; i >= 0; i--) {
        const { node: parent, childKey } = ancestors[i];

        if (parent.type === 'PropertyDefinition' && childKey === 'value') {
            return { error: BINDING_MESSAGES.UNSUPPORTED_IN_SIGNATURE };
        }
        if (FUNCTION_TYPES.has(parent.type) && childKey === 'params') {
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

        const isShortCircuitBranch =
            (parent.type === 'ConditionalExpression' &&
                (childKey === 'consequent' || childKey === 'alternate')) ||
            (parent.type === 'LogicalExpression' && childKey === 'right') ||
            (parent.type === 'CallExpression' &&
                parent.optional === true &&
                childKey === 'arguments') ||
            (parent.type === 'MemberExpression' &&
                parent.optional === true &&
                childKey === 'property');

        if (isShortCircuitBranch) {
            if (containsSuspend(child)) {
                return {
                    error: BINDING_MESSAGES.UNSUPPORTED_IN_SUSPENDING_BRANCH,
                };
            }
            return {
                target: {
                    end: child.end,
                    kind: 'branch',
                    node: child,
                    start: child.start,
                },
            };
        }

        if (
            parent.type === 'ArrowFunctionExpression' &&
            childKey === 'body' &&
            child.type !== 'BlockStatement'
        ) {
            return {
                target: {
                    end: child.end,
                    kind: 'arrow',
                    node: child,
                    start: child.start,
                },
            };
        }

        const isBracelessBody =
            ((parent.type === 'IfStatement' &&
                (childKey === 'consequent' || childKey === 'alternate')) ||
                (LOOP_TYPES.has(parent.type) && childKey === 'body')) &&
            child.type !== 'BlockStatement';

        if (isBracelessBody) {
            return {
                target: {
                    end: child.end,
                    kind: 'braceless',
                    node: child,
                    start: child.start,
                },
            };
        }

        if (
            STATEMENT_CONTAINER_TYPES.has(parent.type) &&
            (childKey === 'body' || childKey === 'consequent')
        ) {
            return {
                target: {
                    end: child.end,
                    kind: 'statement',
                    node: child,
                    start: child.start,
                },
            };
        }

        child = parent;
    }

    return { error: BINDING_MESSAGES.UNSUPPORTED_IN_SIGNATURE };
}
