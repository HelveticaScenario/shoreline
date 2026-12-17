import {
    isIdentifier,
    isNode,
    isValueBindingReference,
    isValueBindingStatement,
    type FunctionNode,
    type Identifier,
    type MemberExpression,
    type ShorelineNode,
    type ValueBindingReference,
} from '../ast';
import { callArguments } from '../astLiterals';
import {
    dotMember,
    isFunction,
    linkBefore,
    memberName,
    resultsOf,
    unwrapAssertions,
    unwrapExpression,
} from '../nodeQueries';
import type { Binding } from '../scope';
import {
    CALLBACKS,
    COPYING_METHODS,
    LIST_CHANGES,
    PLAIN_GLOBALS,
    PLAIN_METHODS,
    PURE_GLOBALS,
    READING_FUNCTIONS,
    READING_METHODS,
} from './methods';
import type { PatchFacts } from './patchFacts';
import { calleeOf, functionOf, isGlobal } from './values';

/** What a value is sure to be. */
type ValueKind =
    /** A string, a number, a boolean, null or undefined. */
    | 'plain'
    /** What the library makes, which the patch cannot change. */
    | 'library'
    /** An array that nothing else holds. Its items can be anything. */
    | 'fresh'
    /** An array. */
    | 'array'
    | 'unknown';

/** Array methods that change the array and give it back. */
const CHANGES_ITSELF = new Set(['copyWithin', 'fill', 'reverse', 'sort']);

/** String methods that may give neither a plain value nor an array. */
const MATCHES = new Set(['match', 'matchAll']);

/** Library functions and methods that give a new array. */
const MADE_FRESH = new Set(['$cartesian', 'chunk']);

/** Library functions and methods whose value the patch may change. */
const MADE_UNKNOWN = new Set([
    '$cGroup',
    '$hzToV',
    '$swing',
    '$wavMeta',
    'pipe',
]);

/** Library methods that change something, or run what they are called on. */
const UNSAFE_METHODS = new Set([
    ...LIST_CHANGES,
    'apply',
    'bind',
    'call',
    'set',
]);

const GIVES_BOOLEAN = new Set([
    '!=',
    '!==',
    '<',
    '<=',
    '==',
    '===',
    '>',
    '>=',
    'in',
    'instanceof',
]);

export class ValueKinds {
    private known = new Map<ShorelineNode | Binding, ValueKind>();
    /** The names whose values are being read, taken to be plain. */
    private readonly reading = new Set<Binding>();

    constructor(
        private readonly facts: PatchFacts,
        /** Whether the type of a name says that its value is plain. */
        private readonly isPlainName: (binding: Binding) => boolean,
    ) {}

    /** What `node` is sure to be. */
    of(node: unknown): ValueKind {
        if (!isNode(node)) {
            return 'unknown';
        }
        // From the inside out, as a chain can be deeper than the call stack.
        const links: ShorelineNode[] = [];
        for (
            let link: ShorelineNode | null = node;
            link && !this.known.has(link);
            link = linkBefore(unwrapExpression(link))
        ) {
            links.push(link);
        }
        links
            .reverse()
            .forEach((link) => this.known.set(link, this.read(link)));
        return this.known.get(node)!;
    }

    private read(node: ShorelineNode): ValueKind {
        const results = resultsOf(unwrapExpression(node));
        if (results[0] !== node) {
            const [kind, ...others] = results.map((one) => this.of(one));
            return others.every((other) => other === kind) ? kind : 'unknown';
        }
        const plainIf = (isSure: boolean) => (isSure ? 'plain' : 'unknown');
        const isPlain = (part: ShorelineNode) => this.of(part) === 'plain';
        switch (node.type) {
            case 'ArrayExpression':
                return 'fresh';
            case 'BinaryExpression':
                return plainIf(
                    GIVES_BOOLEAN.has(node.operator) ||
                        (isPlain(node.left) && isPlain(node.right)),
                );
            case 'CallExpression':
                return this.ofCall(unwrapAssertions(node.callee));
            case 'Identifier':
            case 'ValueBindingReference':
                return this.ofName(node);
            case 'Literal':
                return plainIf(!node.regex && node.bigint === undefined);
            case 'MemberExpression':
                return this.ofMember(node);
            case 'TaggedTemplateExpression':
                return this.isGlobal(node.tag) ? 'library' : 'unknown';
            case 'TemplateLiteral':
                return 'plain';
            case 'UnaryExpression':
                return plainIf(
                    !['-', '~'].includes(node.operator) ||
                        isPlain(node.argument),
                );
            case 'UpdateExpression':
                return plainIf(isPlain(node.argument));
            default:
                return 'unknown';
        }
    }

    /** Whether a call of the method named `name` on `object` changes nothing. */
    isSafeMethod(object: ValueKind, name: string | null): boolean {
        if (object === 'library') {
            return name !== null && !UNSAFE_METHODS.has(name);
        }
        if (this.facts.hasHiddenCalls) {
            return false;
        }
        switch (object) {
            case 'plain':
                return true;
            case 'unknown':
                return this.facts.isReadingMethod(name);
            default:
                return (
                    name !== null &&
                    (READING_METHODS.has(name) ||
                        (object === 'fresh' &&
                            (LIST_CHANGES.has(name) || name === 'pipe')))
                );
        }
    }

    /** Whether `callee` gives the same plain value each time it is called. */
    isPureFunction(callee: ShorelineNode): boolean {
        const [root, member] = this.globalPath(callee).split('.');
        return PURE_GLOBALS.has(root) && member !== 'random';
    }

    /** Whether a call of `callee` changes nothing but by what it is given. */
    isSafeCallee(callee: ShorelineNode): boolean {
        const path = this.globalPath(callee);
        if (this.isPureFunction(callee)) {
            return true;
        }
        if (READING_FUNCTIONS.has(path)) {
            return !this.facts.hasIterators && !this.facts.hasHiddenCalls;
        }
        return callee.type === 'MemberExpression'
            ? path !== 'Math.random' &&
                  this.isSafeMethod(this.of(callee.object), memberName(callee))
            : this.isGlobal(callee);
    }

    /** Whether what the call `node` calls may call its argument at `i`. */
    mayCall(node: ShorelineNode, i: number): boolean {
        const callee = calleeOf(node)!;
        const name = isIdentifier(callee) ? callee.name : memberName(callee);
        const at = name === null ? i : CALLBACKS.get(name);
        return (
            at === i ||
            (at !== undefined &&
                callArguments(node).some(
                    ({ type }) => type === 'SpreadElement',
                ))
        );
    }

    /** Whether `node` names what the library or the language has. */
    isGlobal(node: unknown): boolean {
        return (
            isNode(node) &&
            isGlobal(node, this.facts.scopes) &&
            (node.name.startsWith('$') || node.name === 'Math')
        );
    }

    /** The function that `binding` always holds, if it is in the patch. */
    functionOf(binding: Binding): FunctionNode | null {
        const { scopes } = this.facts;
        return (binding.kind === 'const' || binding.kind === 'function') &&
            scopes.declarationsOf(binding).length === 1 &&
            !this.facts.changes(binding)
            ? functionOf(binding, scopes)
            : null;
    }

    /** The function that `node` is, or always names, if it is in the patch. */
    functionAt(node: ShorelineNode): FunctionNode | null {
        const binding =
            isIdentifier(node) || isValueBindingReference(node)
                ? this.facts.scopes.resolve(node)
                : null;
        return isFunction(node) ? node : binding && this.functionOf(binding);
    }

    /** `node` written as `name` or `name.member`, when `name` is a global. */
    private globalPath(node: ShorelineNode): string {
        const member = dotMember(node);
        const root = member ? unwrapAssertions(member.object) : node;
        return isGlobal(root, this.facts.scopes)
            ? [root.name, member?.name].filter(Boolean).join('.')
            : '';
    }

    private ofName(node: Identifier | ValueBindingReference): ValueKind {
        const { scopes } = this.facts;
        const binding = scopes.resolve(node);
        if (!binding) {
            if (isValueBindingReference(node)) {
                return 'unknown';
            }
            return this.isGlobal(node)
                ? 'library'
                : PLAIN_GLOBALS.has(node.name)
                  ? 'plain'
                  : 'unknown';
        }
        if (binding.kind === 'track') {
            return 'library';
        }
        if (this.reading.has(binding)) {
            return 'plain';
        }
        const kind = this.known.get(binding) ?? this.ofHeld(binding);
        this.known.set(binding, kind);
        return kind;
    }

    private ofHeld(binding: Binding): ValueKind {
        // What is known while a name is taken to be plain holds only then.
        const { known } = this;
        this.known = new Map();
        this.reading.add(binding);
        const held = this.ofValues(binding);
        this.reading.delete(binding);
        this.known = known;
        // What a name holds, other code can hold too.
        return held === 'fresh'
            ? 'array'
            : held === 'unknown' && this.isPlainName(binding)
              ? 'plain'
              : held;
    }

    /** What every value of `binding` is sure to be. */
    private ofValues(binding: Binding): ValueKind {
        const { scopes } = this.facts;
        const declarator = scopes.parentOf(binding.node);
        if (isValueBindingStatement(declarator)) {
            return this.of(declarator.body);
        }
        if (
            (binding.kind !== 'const' && binding.kind !== 'let') ||
            declarator?.type !== 'VariableDeclarator' ||
            declarator.id !== binding.node
        ) {
            return 'unknown';
        }
        const first = this.of(declarator.init);
        const isFixed = this.facts.writesTo(binding).every((name) => {
            const write = scopes.parentOf(name);
            return (
                first === 'plain' &&
                (write?.type === 'UpdateExpression' ||
                    (write?.type === 'AssignmentExpression' &&
                        this.of(write.right) === 'plain'))
            );
        });
        return isFixed ? first : 'unknown';
    }

    private ofMember(node: MemberExpression): ValueKind {
        const object = this.of(node.object);
        const name = memberName(node);
        if (object === 'unknown') {
            return 'unknown';
        }
        if (name === 'length') {
            return 'plain';
        }
        if (object === 'library') {
            return /^Math\.[A-Z]/.test(this.globalPath(node))
                ? 'plain'
                : 'library';
        }
        return 'unknown';
    }

    private ofCall(callee: ShorelineNode): ValueKind {
        if (
            this.isPureFunction(callee) ||
            this.globalPath(callee) === 'Math.random'
        ) {
            return 'plain';
        }
        if (callee.type !== 'MemberExpression') {
            return this.isGlobal(callee) && isIdentifier(callee)
                ? this.ofMade(callee.name)
                : 'unknown';
        }
        const object = this.of(callee.object);
        const name = memberName(callee) ?? '';
        switch (object) {
            case 'array':
            case 'fresh':
                return COPYING_METHODS.has(name) ||
                    name === 'splice' ||
                    (object === 'fresh' && CHANGES_ITSELF.has(name))
                    ? 'fresh'
                    : PLAIN_METHODS.has(name) || name === 'forEach'
                      ? 'plain'
                      : 'unknown';
            case 'library':
                return this.ofMade(name);
            case 'plain':
                return name === 'split'
                    ? 'fresh'
                    : name === '' || MATCHES.has(name)
                      ? 'unknown'
                      : 'plain';
            default:
                return PLAIN_METHODS.has(name) &&
                    this.facts.isReadingMethod(name)
                    ? 'plain'
                    : 'unknown';
        }
    }

    /** What a library function or method named `name` gives. */
    private ofMade(name: string): ValueKind {
        return name === '$note'
            ? 'plain'
            : MADE_FRESH.has(name)
              ? 'fresh'
              : MADE_UNKNOWN.has(name)
                ? 'unknown'
                : 'library';
    }
}
