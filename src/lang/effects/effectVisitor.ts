import {
    isIdentifier,
    isNode,
    isValueBindingReference,
    type BinaryExpression,
    type CallExpression,
    type FunctionNode,
    type MemberExpression,
    type ShorelineNode,
    type SourceSpan,
    type TaggedTemplateExpression,
    type UnaryExpression,
} from '../ast';
import { isFunction, isTypeNode } from '../nodeQueries';
import type { Binding } from '../scope';
import { containsSpan } from '../spans';
import { forEachChildNode, walkAst } from '../walk';
import type { Effect } from './effects';
import { givenBy, setsPatch } from './givenValues';
import { KNOWN_GLOBALS } from './methods';
import { isSetAt } from './nameUses';
import type { PatchFacts } from './patchFacts';
import { argumentsOf, calleeOf, isGlobal } from './values';
import type { ValueKinds } from './valueKinds';

/** Is told of each effect, the code that has it, and a name that it reads. */
type Note = (effect: Effect, node: ShorelineNode, name?: Binding) => void;

/** Operators that use their values as they are. */
const PLAIN_OPERATORS = new Set(['!', '!==', '===', 'typeof', 'void']);

/** Tells what code does, and what the functions of the patch that it runs do. */
export class EffectVisitor {
    /** The call that runs the function being read, if one is. */
    private caller: ShorelineNode | null = null;
    private run = new Set<ShorelineNode>();

    constructor(
        private readonly facts: PatchFacts,
        private readonly kinds: ValueKinds,
        private readonly onEffect: Note,
        /** Where the code would run. */
        private readonly at: ShorelineNode | null,
    ) {}

    /** Reads `root`, less what stays inside `local`. */
    visit(root: ShorelineNode, local: SourceSpan = root): void {
        walkAst(root, (node) => {
            if (isTypeNode(node)) {
                return false;
            }
            this.own(node, local);
            return !isFunction(node);
        });
    }

    private note(effect: Effect, node: ShorelineNode, name?: Binding): void {
        this.onEffect(effect, this.caller ?? node, name);
    }

    /** Tells what `node` does, less what its parts do. */
    private own(node: ShorelineNode, local: SourceSpan): void {
        switch (node.type) {
            case 'ArrayExpression':
            case 'ArrowFunctionExpression':
            case 'FunctionExpression':
            case 'ObjectExpression':
                this.note('creates', node);
                return;
            case 'ArrayPattern': {
                const parent = this.facts.scopes.parentOf(node);
                this.iterate(
                    parent?.type === 'VariableDeclarator' ? parent.init : null,
                    node,
                );
                return;
            }
            case 'AssignmentExpression':
                this.write(node.left, local, node);
                if (node.operator !== '=') {
                    this.convert(node.left);
                    this.convert(node.right);
                }
                return;
            case 'AwaitExpression':
            case 'ClassDeclaration':
            case 'ClassExpression':
            case 'ImportExpression':
            case 'NewExpression':
            case 'TSEnumDeclaration':
            case 'TSModuleDeclaration':
            case 'YieldExpression':
                this.note('changes', node);
                return;
            case 'BinaryExpression':
            case 'UnaryExpression':
                this.operator(node);
                return;
            case 'BreakStatement':
            case 'ContinueStatement':
            case 'ReturnStatement':
                if (!this.caller) {
                    this.note('leaves', node);
                }
                return;
            case 'CallExpression':
            case 'TaggedTemplateExpression':
                this.call(node);
                return;
            case 'ForInStatement':
                this.write(node.left, local, node);
                this.members(node);
                return;
            case 'ForOfStatement':
                this.write(node.left, local, node);
                this.iterate(node.right, node);
                if (node.await) {
                    this.note('changes', node);
                }
                return;
            case 'Identifier':
            case 'ValueBindingReference':
                this.name(node, local);
                return;
            case 'InlineBindingExpression':
                this.note('binds', node);
                return;
            case 'Literal':
                if (node.regex) {
                    this.note('creates', node);
                }
                return;
            case 'MemberExpression':
                this.member(node);
                return;
            case 'ObjectPattern':
                this.members(node);
                return;
            case 'Property':
                if (node.computed) {
                    this.convert(node.key);
                }
                return;
            case 'SpreadElement':
                if (
                    this.facts.scopes.parentOf(node)?.type ===
                    'ObjectExpression'
                ) {
                    this.members(node);
                } else {
                    this.iterate(node.argument, node);
                }
                return;
            case 'TemplateLiteral':
                node.expressions.forEach((part) => this.convert(part));
                return;
            case 'ThisExpression':
                this.note('runs', node);
                return;
            case 'ThrowStatement':
                this.note('leaves', node);
                return;
            case 'UpdateExpression':
                this.write(node.argument, local, node);
                this.convert(node.argument);
        }
    }

    private name(node: ShorelineNode, local: SourceSpan): void {
        if (!isIdentifier(node) && node.type !== 'ValueBindingReference') {
            return;
        }
        const { scopes } = this.facts;
        const binding = scopes.resolve(node);
        if (!binding) {
            if (
                isIdentifier(node) &&
                scopes.meaningOf(node) !== null &&
                !node.name.startsWith('$') &&
                !KNOWN_GLOBALS.has(node.name)
            ) {
                // Code may change any other global.
                this.note('members', node);
                this.note('runs', node);
            }
            return;
        }
        if (containsSpan(local, binding.node)) {
            return;
        }
        if (this.facts.changes(binding) || binding.kind === 'inline') {
            this.note('names', node, binding);
        }
        if (this.at && !isSetAt(binding, this.at, scopes)) {
            this.note('runs', node);
        }
    }

    private member(node: MemberExpression): void {
        const { computed, object, property } = node;
        const kind = this.kinds.of(object);
        if (
            isGlobal(object, this.facts.scopes) &&
            KNOWN_GLOBALS.has(object.name)
        ) {
            return;
        }
        if (kind === 'array' || kind === 'unknown') {
            this.members(node);
        } else if (!this.kinds.isGlobal(object)) {
            // Only a library global is sure to have members.
            this.note('runs', node);
        }
        if (computed) {
            this.convert(property);
        }
    }

    /** Tells what reading the members of any object may do. */
    private members(node: ShorelineNode): void {
        this.note('members', node);
        this.note('runs', node);
        this.hiddenCalls(node);
    }

    private hiddenCalls(node: ShorelineNode): void {
        if (this.facts.hasHiddenCalls) {
            this.note('changes', node);
        }
    }

    /** Tells what using `node` as text, or as a number, may do. */
    private convert(node: ShorelineNode): void {
        const kind = this.kinds.of(node);
        if (kind !== 'plain') {
            this.note('runs', node);
        }
        if (kind !== 'plain' && kind !== 'library') {
            this.hiddenCalls(node);
            this.give(node, node, false);
        }
    }

    private operator(node: BinaryExpression | UnaryExpression): void {
        const { operator } = node;
        if (operator === 'delete') {
            this.note('changes', node);
        } else if (operator === 'in' || operator === 'instanceof') {
            this.members(node);
        } else if (!PLAIN_OPERATORS.has(operator)) {
            forEachChildNode(node, (part) => this.convert(part));
        }
    }

    /** Tells what taking the items of `value` one by one may do. */
    private iterate(value: unknown, node: ShorelineNode): void {
        this.note('runs', node);
        const kind = this.kinds.of(value);
        if (kind === 'unknown' && this.facts.hasIterators) {
            this.note('changes', node);
        } else if (kind === 'array' || kind === 'unknown') {
            this.members(node);
        } else {
            this.hiddenCalls(node);
        }
    }

    private write(
        target: ShorelineNode,
        local: SourceSpan,
        node: ShorelineNode,
    ): void {
        const binding = isIdentifier(target)
            ? this.facts.scopes.resolve(target)
            : null;
        const staysLocal =
            target.type === 'VariableDeclaration' ||
            (binding && containsSpan(local, binding.node));
        this.note(staysLocal ? 'runs' : 'changes', node);
    }

    private call(node: CallExpression | TaggedTemplateExpression): void {
        const { facts, kinds } = this;
        const callee = calleeOf(node)!;
        if (
            isFunction(callee) ||
            ((isIdentifier(callee) || isValueBindingReference(callee)) &&
                facts.scopes.resolve(callee))
        ) {
            this.runFunction(kinds.functionAt(callee), node);
            return;
        }
        const object =
            callee.type === 'MemberExpression'
                ? kinds.of(callee.object)
                : 'library';
        if (!kinds.isSafeCallee(callee) || setsPatch(callee)) {
            this.note('changes', node);
            return;
        }
        this.note('creates', node);
        this.note('runs', node);
        const args = argumentsOf(node);
        if (kinds.isPureFunction(callee)) {
            args.forEach((arg) => this.convert(arg));
            return;
        }
        if (object === 'library') {
            this.note('modules', node);
        } else if (object === 'fresh') {
            // Its items may be read.
            this.members(node);
        }
        args.forEach((arg, i) => {
            if (object !== 'library' && isFunction(arg)) {
                this.runFunction(arg, node);
            } else {
                this.give(arg, node, kinds.mayCall(node, i));
            }
        });
    }

    /** Tells what library code may do with `value` in the call `node`. */
    private give(
        value: ShorelineNode,
        node: ShorelineNode,
        calls: boolean,
    ): void {
        const given = givenBy(value, this.facts, this.kinds, calls);
        given.effects.forEach((effect) => this.note(effect, node));
        if (calls) {
            given.functions.forEach((fn) => this.runFunction(fn, node));
        }
    }

    /** Tells what the call `node` of `fn` does. */
    private runFunction(fn: FunctionNode | null, node: ShorelineNode): void {
        if (!fn || fn.async || fn.generator) {
            this.note('changes', node);
            return;
        }
        this.note('creates', node);
        this.note('runs', node);
        const isOuter = this.caller === null;
        if (isOuter) {
            this.caller = node;
            this.run = new Set();
        }
        if (!this.run.has(fn)) {
            this.run.add(fn);
            [...fn.params, fn.body].filter(isNode).forEach((part) => {
                this.visit(part, fn);
            });
        }
        if (isOuter) {
            this.caller = null;
        }
    }
}
