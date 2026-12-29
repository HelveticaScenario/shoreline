import { isIdentifier, type FunctionNode, type ShorelineNode } from './ast';
import { isGlobal, rootOf } from './effects/values';
import { MODULE_GROUPS } from './facets/params';
import {
    dotMember,
    isFunction,
    keyName,
    memberName,
    propertyName,
    type DotMember,
    unwrapAssertions,
    unwrapExpression,
} from './nodeQueries';
import type { ScopeIndex } from './scope';
import { walkAst } from './walk';

/** Bindings whose members are the patch's own, whatever they are called. */
const OWNERS: ReadonlySet<string> = new Set(['class', 'enum', 'namespace']);

/** Members of a signal or a pattern that hold functions: `x.mi`, `p.trans`. */
const FUNCTION_HOLDERS: ReadonlySet<string> = new Set([
    ...MODULE_GROUPS,
    'shift',
    'trans',
]);

/** Expressions whose value is never a function. */
const NEVER_FUNCTIONS: ReadonlySet<string> = new Set([
    'ArrayExpression',
    'BinaryExpression',
    'Literal',
    'ObjectExpression',
    'TaggedTemplateExpression',
    'TemplateLiteral',
    'UnaryExpression',
]);

/** What the names of a patch always hold. */
export class HeldValues {
    private methods: ReadonlySet<string> | null = null;

    constructor(private readonly scopes: ScopeIndex) {}

    /** What `node` always is, through the consts and `:=` names that hold it. */
    valueOf(node: ShorelineNode): ShorelineNode {
        const seen = new Set<ShorelineNode>();
        let value = unwrapExpression(node);
        while (!seen.has(value)) {
            seen.add(value);
            const init =
                isIdentifier(value) && this.scopes.resolve(value)?.init;
            value = init ? unwrapExpression(init) : value;
        }
        return value;
    }

    /** The one function of the patch that `node` is, or names. */
    functionAt(node: ShorelineNode): FunctionNode | null {
        const value = this.valueOf(node);
        if (isFunction(value)) {
            return value;
        }
        const binding = isIdentifier(value) && this.scopes.resolve(value);
        if (!binding || binding.kind !== 'function') {
            return null;
        }
        const [declared, ...more] = this.scopes.declarationsOf(binding);
        const fn = declared && !more.length && this.scopes.parentOf(declared);
        return fn && isFunction(fn) ? fn : null;
    }

    /** The name of the global that `node` is written as, or null. */
    globalAt(node: ShorelineNode): string | null {
        const value = unwrapAssertions(node);
        return isGlobal(value, this.scopes) ? value.name : null;
    }

    /**
     * The member that `node` always is, as in `$v.src`, also when a const holds it
     * or is made from it: `const { src } = $v`.
     */
    memberAt(node: ShorelineNode): DotMember | null {
        const value = this.valueOf(node);
        const name = memberName(value);
        if (value.type === 'MemberExpression') {
            return name === null ? null : { name, object: value.object };
        }
        const binding = isIdentifier(value) && this.scopes.resolve(value);
        if (!binding || binding.kind !== 'const') {
            return null;
        }
        const part = this.scopes.parentOf(binding.node);
        const pattern = part && this.scopes.parentOf(part);
        const declared = pattern && this.scopes.parentOf(pattern);
        const key = part && propertyName(part);
        return key && declared?.type === 'VariableDeclarator' && declared.init
            ? { name: key, object: declared.init }
            : null;
    }

    /** Whether the members of `node` are what the patch put in an object. */
    ownsMembers(node: ShorelineNode): boolean {
        const value = this.valueOf(node);
        const binding = isIdentifier(value) && this.scopes.resolve(value);
        return (
            value.type === 'ObjectExpression' ||
            value.type === 'NewExpression' ||
            (!!binding && OWNERS.has(binding.kind))
        );
    }

    /**
     * Whether something the patch makes, such as an object, a class or a
     * namespace, can have a function of its own as its member `name`.
     */
    declaresMethod(name: string): boolean {
        this.methods ??= this.declaredMethods();
        return this.methods.has(name);
    }

    private declaredMethods(): ReadonlySet<string> {
        const names = new Set<string>();
        const add = (name: string | null, value: ShorelineNode | null) => {
            if (name !== null && value && this.canBeFunction(value)) {
                names.add(name);
            }
        };
        walkAst(this.scopes.root.node, (node) => {
            switch (node.type) {
                case 'ObjectExpression':
                    for (const part of node.properties) {
                        if (part.type === 'Property') {
                            add(keyName(part.key, part.computed), part.value);
                        }
                    }
                    break;
                case 'MethodDefinition':
                case 'PropertyDefinition':
                    add(keyName(node.key, node.computed), node.value);
                    break;
                case 'TSParameterProperty': {
                    const { parameter } = node;
                    const name =
                        parameter.type === 'AssignmentPattern'
                            ? parameter.left
                            : parameter;
                    add(keyName(name, false), name);
                    break;
                }
                case 'AssignmentExpression':
                    add(memberName(node.left), node.right);
                    break;
            }
        });
        for (const { bindings, node } of this.scopes.all) {
            if (node.type === 'TSModuleDeclaration') {
                bindings.forEach((_, name) => names.add(name));
            }
        }
        return names;
    }

    /** Whether `node` can be a function: any value but one that surely is not. */
    private canBeFunction(node: ShorelineNode): boolean {
        const value = this.valueOf(node);
        if (value.type !== 'CallExpression') {
            const isTrack =
                isIdentifier(value) &&
                this.scopes.resolve(value)?.kind === 'track';
            return !isTrack && !NEVER_FUNCTIONS.has(value.type);
        }
        const root = rootOf(value, this.scopes);
        return !(isGlobal(root, this.scopes) && root.name.startsWith('$'));
    }

    /** Whether `node` is no signal but holds functions: `Math`, `$mi`, `x.mi`. */
    isLibrary(node: ShorelineNode): boolean {
        const value = this.valueOf(node);
        return (
            isGlobal(value, this.scopes) ||
            FUNCTION_HOLDERS.has(dotMember(value)?.name ?? '')
        );
    }
}
