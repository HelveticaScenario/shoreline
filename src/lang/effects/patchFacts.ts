import { isIdentifier, isNode, type Program, type ShorelineNode } from '../ast';
import { isFunction, keyName, memberName } from '../nodeQueries';
import type { Binding, ScopeIndex } from '../scope';
import { isWritten } from '../scopeNames';
import { walkAst } from '../walk';
import { ITERATOR_METHODS, READING_METHODS } from './methods';
import { NameUses } from './nameUses';
import { isGlobal } from './values';
import { ValueKinds } from './valueKinds';

/** What the rest of a patch says about its objects, and the code they run. */
export class PatchFacts extends NameUses {
    /** What values are, as far as the text alone tells. */
    kinds = new ValueKinds(this, () => false);
    /** Whether code in text can read the patch's names. */
    readsNamesInText = false;
    /** Whether the patch makes something that can be read only once. */
    hasIterators = false;
    /**
     * Names the patch may give functions as members; null for any name, as
     * until all of the patch is read.
     */
    private readonly ownMembers: ReadonlySet<string> | null = null;

    constructor(program: Program, scopes: ScopeIndex) {
        super(program, scopes);
        const members = new Set<string | null>();
        walkAst(program, (node) => this.learn(node, members));
        if (!members.has(null)) {
            this.ownMembers = members as Set<string>;
        }
        this.kinds = new ValueKinds(this, () => false);
    }

    private learn(node: ShorelineNode, members: Set<string | null>): void {
        const word = isIdentifier(node)
            ? node.name
            : node.type === 'Literal'
              ? String(node.value)
              : '';
        this.readsNamesInText ||=
            word === 'eval' || node.type === 'WithStatement';
        this.hasIterators ||= isFunction(node) && node.generator;
        switch (node.type) {
            case 'MemberExpression': {
                const isStatic =
                    isGlobal(node.object, this.scopes) &&
                    node.object.name === 'Object';
                const name = memberName(node);
                this.hasIterators ||=
                    !isStatic && ITERATOR_METHODS.has(name ?? '');
                if (isWritten(node, this.scopes)) {
                    const write = this.scopes.parentOf(node);
                    if (
                        write?.type !== 'AssignmentExpression' ||
                        write.operator !== '=' ||
                        !this.isNoFunction(write.right)
                    ) {
                        members.add(name);
                    }
                }
                break;
            }
            case 'MethodDefinition':
            case 'Property':
            case 'PropertyDefinition':
                if (
                    this.scopes.parentOf(node)?.type !== 'ObjectPattern' &&
                    !this.isNoFunction(node.value)
                ) {
                    members.add(keyName(node.key, node.computed));
                }
        }
    }

    private isNoFunction(value: unknown): boolean {
        const kind = this.kinds.of(value);
        return (
            kind === 'plain' ||
            (kind === 'library' &&
                isNode(value) &&
                value.type === 'CallExpression')
        );
    }

    /**
     * Where `binding` gets a value after its first. A loop gives a `var` in it
     * a new value each time round.
     */
    writesOf(binding: Binding): readonly ShorelineNode[] {
        const writes = this.writesTo(binding);
        return binding.kind === 'var' ? [binding.node, ...writes] : writes;
    }

    /** Whether a method named `name` is a built-in one that only reads. */
    isReadingMethod(name: string | null): boolean {
        return (
            name !== null &&
            READING_METHODS.has(name) &&
            this.ownMembers !== null &&
            !this.ownMembers.has(name)
        );
    }
}
