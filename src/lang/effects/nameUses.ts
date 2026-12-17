import {
    isIdentifier,
    type Identifier,
    type Program,
    type ShorelineNode,
    type SourceSpan,
} from '../ast';
import { isFunction } from '../nodeQueries';
import type { Binding, ScopeIndex } from '../scope';
import { isWritten } from '../scopeNames';
import { containsSpan } from '../spans';
import { walkAst } from '../walk';
import { makesHiddenCalls } from './hiddenCalls';

/** Names in one patch, and which of them get a new value after their first. */
export class NameUses {
    /** Whether code of the patch may run where no call is written. */
    readonly hasHiddenCalls: boolean;
    private readonly writes = new Map<Binding, readonly Identifier[]>();

    constructor(
        program: Program,
        readonly scopes: ScopeIndex,
    ) {
        let hasHiddenCalls = false;
        walkAst(program, (node) => {
            hasHiddenCalls ||= makesHiddenCalls(node);
        });
        this.hasHiddenCalls = hasHiddenCalls;
    }

    /** Where `binding` gets a value after its first. */
    writesTo(binding: Binding): readonly Identifier[] {
        const known = this.writes.get(binding);
        if (known) {
            return known;
        }
        const writes = this.scopes
            .references(binding)
            .filter(
                (use): use is Identifier =>
                    isIdentifier(use) && isWritten(use, this.scopes),
            );
        this.writes.set(binding, writes);
        return writes;
    }

    /** Whether reading `binding` at another time can give another value. */
    changes(binding: Binding): boolean {
        return binding.kind === 'var' || this.writesTo(binding).length > 0;
    }

    /** What `code` uses of the names declared outside it. */
    usedIn(code: ShorelineNode, span: SourceSpan = code): Identifier[] {
        const found: Identifier[] = [];
        walkAst(code, (node) => {
            const binding = isIdentifier(node)
                ? this.scopes.resolve(node)
                : null;
            if (binding && !containsSpan(span, binding.node)) {
                found.push(node as Identifier);
            }
        });
        return found;
    }

    isUsedOutside(binding: Binding, span: SourceSpan): boolean {
        return this.scopes
            .references(binding)
            .some((use) => !containsSpan(span, use));
    }
}

const BLOCK_TYPES = new Set([
    'BlockExpression',
    'BlockStatement',
    'Program',
    'StaticBlock',
    'SwitchStatement',
]);

const SETTER =
    /^(?:(?:Class|InlineBinding|TSEnum|TSModule|Variable)(?:Declaration|Expression)|ValueBindingStatement)$/;

/** Where the code that gives `binding` its value ends. */
function setterEnd({ node }: Binding, scopes: ScopeIndex): number {
    let inner: ShorelineNode = node;
    let around = scopes.parentOf(node);
    while (around && !SETTER.test(around.type)) {
        if (isFunction(around) || around.type === 'CatchClause') {
            return inner.end;
        }
        inner = around;
        around = scopes.parentOf(around);
    }
    const loop = around && scopes.parentOf(around);
    if (
        (loop?.type === 'ForInStatement' || loop?.type === 'ForOfStatement') &&
        loop.left === around
    ) {
        return loop.body.start;
    }
    return around?.end ?? Infinity;
}

/** Whether `binding` is sure to have its value when `node` starts to run. */
export function isSetAt(
    binding: Binding,
    node: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    const { kind, scope } = binding;
    if (kind === 'function' || kind === 'import' || kind === 'track') {
        return true;
    }
    if (scope.node.type === 'SwitchStatement') {
        return false;
    }
    // A function can run as soon as it is made: where it is written, or where
    // its block starts for one that is declared.
    let start = node.start;
    let around: ShorelineNode | null = node;
    while (around && around !== scope.node) {
        if (isFunction(around)) {
            let made: ShorelineNode | null = around;
            while (
                made &&
                around.type === 'FunctionDeclaration' &&
                !BLOCK_TYPES.has(made.type)
            ) {
                made = scopes.parentOf(made);
            }
            start = (made ?? around).start;
        }
        around = scopes.parentOf(around);
    }
    return setterEnd(binding, scopes) <= start;
}
