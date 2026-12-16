/** Reading the values that code works with. */
import {
    isIdentifier,
    isInlineBindingExpression,
    isNode,
    isValueBindingReference,
    type FunctionNode,
    type Identifier,
    type ShorelineNode,
} from '../ast';
import { openNode } from '../nodeBase';
import { callArguments } from '../astLiterals';
import { isFunction, unwrapAssertions } from '../nodeQueries';
import type { Binding, ScopeIndex } from '../scope';
import { walkAst } from '../walk';

/** Where each kind of link in a chain holds the rest of it. */
const CHAIN_KEYS: Readonly<Record<string, string>> = {
    CallExpression: 'callee',
    InlineBindingExpression: 'right',
    MemberExpression: 'object',
    NewExpression: 'callee',
    TaggedTemplateExpression: 'tag',
};

/** `node` with every cast, type argument and `?.` chain around it. */
export function withAssertions(
    node: ShorelineNode,
    scopes: ScopeIndex,
): ShorelineNode {
    let outer = node;
    while (true) {
        const parent = scopes.parentOf(outer);
        if (!parent || unwrapAssertions(parent) === parent) {
            return outer;
        }
        outer = parent;
    }
}

/** Whether what `node` is part of declares types only, so none of it runs. */
function isAmbient(node: ShorelineNode, scopes: ScopeIndex): boolean {
    let at: ShorelineNode | null = node;
    while (
        at &&
        !('declare' in at && at.declare) &&
        at.type !== 'TSDeclareFunction'
    ) {
        at = scopes.parentOf(at);
    }
    return at !== null;
}

/** Whether `node` is a name that the patch gives no value of its own. */
export function isGlobal(
    node: ShorelineNode,
    scopes: ScopeIndex,
): node is Identifier {
    const binding = isIdentifier(node) && scopes.resolve(node);
    return (
        binding === null ||
        (binding &&
            scopes
                .declarationsOf(binding)
                .every((name) => isAmbient(name, scopes)))
    );
}

/** What a chain of calls and members starts from, through constants. */
export function rootOf(node: ShorelineNode, scopes: ScopeIndex): ShorelineNode {
    const seen = new Set<Binding>();
    let root = unwrapAssertions(node);
    while (true) {
        const next = openNode(root)[CHAIN_KEYS[root.type] ?? ''];
        if (isNode(next)) {
            root = unwrapAssertions(next);
            continue;
        }
        const binding =
            isIdentifier(root) || isValueBindingReference(root)
                ? scopes.resolve(root)
                : null;
        if (!binding?.init || seen.has(binding)) {
            return root;
        }
        seen.add(binding);
        root = unwrapAssertions(binding.init);
    }
}

/** What the call or tagged template `node` calls. */
export function calleeOf(node: ShorelineNode): ShorelineNode | null {
    const callee =
        node.type === 'TaggedTemplateExpression'
            ? node.tag
            : 'callee' in node
              ? node.callee
              : null;
    return callee && unwrapAssertions(callee);
}

/** The arguments of a call, without the `...` of any. */
export function argumentsOf(node: ShorelineNode): ShorelineNode[] {
    return callArguments(node).map((arg) =>
        arg.type === 'SpreadElement' ? arg.argument : arg,
    );
}

/** What code uses of the function it is in. */
interface FunctionUses {
    /** Its `this`, `arguments` or `new.target`. */
    own: boolean;
    /** Its `super`, which few places allow. */
    super: boolean;
}

/** What `code` uses of the function around it, through arrow functions. */
export function functionUses(
    code: ShorelineNode,
    scopes: ScopeIndex,
): FunctionUses {
    const found = { own: false, super: false };
    walkAst(code, (node) => {
        if (
            node.type === 'ClassBody' ||
            (isFunction(node) && node.type !== 'ArrowFunctionExpression')
        ) {
            return false;
        }
        found.own ||=
            node.type === 'ThisExpression' ||
            node.type === 'MetaProperty' ||
            (isIdentifier(node) &&
                node.name === 'arguments' &&
                scopes.resolve(node) === null);
        found.super ||= node.type === 'Super';
    });
    return found;
}

/** The function `binding` is declared as, or is set to for good. */
export function functionOf(
    binding: Binding,
    scopes: ScopeIndex,
): FunctionNode | null {
    const node =
        binding.kind === 'function'
            ? scopes.parentOf(binding.node)
            : binding.init;
    return node && isFunction(node) ? node : null;
}

/** The names `value` binds with `:=`, outside the functions in it. */
export function inlineNames(value: ShorelineNode): Identifier[] {
    const names: Identifier[] = [];
    walkAst(value, (node) => {
        if (isInlineBindingExpression(node) && isIdentifier(node.id)) {
            names.push(node.id);
        }
        return !isFunction(node);
    });
    return names;
}
