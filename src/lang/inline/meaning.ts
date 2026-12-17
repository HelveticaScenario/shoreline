import type {
    Identifier,
    Program,
    ShorelineNode,
    VariableDeclaration,
    VariableDeclarator,
} from '../ast';
import { bindingAtOffset } from '../controls/bindingGroups';
import { findControlCalls } from '../controls/controlCalls';
import {
    evaluate,
    timeline,
    type Effect,
    type Evaluation,
} from '../effects/effects';
import { PatchFacts } from '../effects/patchFacts';
import {
    functionUses,
    inlineNames,
    isGlobal,
    rootOf,
    withAssertions,
} from '../effects/values';
import { isFunction, LOOP_TYPES, unwrapAssertions } from '../nodeQueries';
import { maySkip, runsLate, suspends } from '../runOrder';
import type { ScopeIndex } from '../scope';
import { containsSpan } from '../spans';
import { nodesAround } from '../walk';
import { givesCode, mayBeCopied, readsNameOrCode } from './copies';
import { mutations } from './mutations';

/** A variable whose value may take the place of its name. */
export interface InlineTarget {
    name: Identifier;
    declarator: VariableDeclarator;
    /** The `const`, `let` or `var` statement. */
    statement: VariableDeclaration;
    value: ShorelineNode;
    /** Every place that reads the variable, in order. */
    uses: readonly Identifier[];
}

/** Parts of a loop that run once, before it. */
const LOOP_ENTRY_KEYS = ['init', 'right'];

/** How a use is reached from the list of statements its variable is in. */
interface Path {
    /** It runs when a function is called, or a class is made. */
    deferred: boolean;
    /** It has a `this` of its own. */
    ownThis: boolean;
    /** It may not run. */
    optional: boolean;
    /** It is in another list of statements. */
    nested: boolean;
    /** It may run more than once. */
    repeats: boolean;
    /** Where the code ends that may run before it. */
    until: number;
}

/** Whether code after `child` in `parent` may run before it. */
function runsOutOfOrder(parent: ShorelineNode, child: ShorelineNode): boolean {
    return (
        runsLate(parent, child) ||
        (parent.type === 'SwitchStatement' && child !== parent.discriminant)
    );
}

/** The way from `container` in to `use`, or null when `use` is not in it. */
function pathTo(use: ShorelineNode, container: ShorelineNode): Path | null {
    const placed = nodesAround(container, use).at(-1);
    if (placed?.node !== use) {
        return null;
    }
    const path: Path = {
        deferred: false,
        nested: false,
        optional: false,
        ownThis: false,
        repeats: false,
        until: use.start,
    };
    const steps = placed.path;
    for (const [i, step] of steps.entries()) {
        const { childKey, node } = step;
        if (i === 0) {
            continue;
        }
        if (isFunction(node)) {
            path.deferred = true;
            path.ownThis ||= node.type !== 'ArrowFunctionExpression';
        } else if (node.type === 'ClassBody') {
            path.deferred = path.ownThis = true;
        } else if (
            LOOP_TYPES.has(node.type) &&
            !LOOP_ENTRY_KEYS.includes(childKey)
        ) {
            path.repeats = path.optional = true;
            path.until = Math.max(path.until, node.end);
        } else if (
            node.type === 'BlockStatement' ||
            node.type === 'BlockExpression'
        ) {
            path.nested = true;
        }
        if (runsOutOfOrder(node, steps[i + 1]?.node ?? use)) {
            path.until = Math.max(path.until, node.end);
        }
        path.optional ||= maySkip(step);
    }
    return path;
}

/** What `node` runs in: a function, a class's field, or null for the patch. */
function bodyAround(
    node: ShorelineNode,
    scopes: ScopeIndex,
): ShorelineNode | null {
    let child = node;
    let around = scopes.parentOf(child);
    while (
        around &&
        !isFunction(around) &&
        !(around.type === 'PropertyDefinition' && around.value === child)
    ) {
        child = around;
        around = scopes.parentOf(child);
    }
    return around;
}

/** Whether a loop runs both `a` and `b`, over names that `owner` holds. */
function isRepeatedWith(
    a: ShorelineNode,
    b: ShorelineNode,
    owner: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    for (
        let around = scopes.parentOf(b);
        around && !isFunction(around);
        around = scopes.parentOf(around)
    ) {
        if (LOOP_TYPES.has(around.type) && containsSpan(around, a)) {
            return !containsSpan(around, owner);
        }
    }
    return false;
}

/** When a value may come out another way than at its declaration. */
interface Changes {
    /** The first offset in the patch where it may. */
    from: number;
    /** It may by the time a function that uses it is called. */
    later: boolean;
}

/**
 * When what `value`, the value of `target`, reads may change. Code after the
 * declaration may do anything from `unknownFrom` on.
 */
function changesOf(
    { declarator, statement }: InlineTarget,
    value: Evaluation,
    unknownFrom: number,
    program: Program,
    facts: PatchFacts,
    moduleWords: ReadonlySet<string>,
): Changes {
    const { scopes } = facts;
    const home = bodyAround(statement, scopes);
    const changes: Changes = { from: Infinity, later: false };
    const add = (write: ShorelineNode, owner: ShorelineNode): void => {
        const isHere = bodyAround(write, scopes) === home;
        // Another call of the same function can write what calls share.
        const isShared =
            !isHere || (home !== null && !containsSpan(home, owner));
        if (isShared) {
            changes.from = Math.min(changes.from, unknownFrom);
        }
        if (isHere && write.end > declarator.end) {
            changes.from = Math.min(changes.from, write.start + 1);
        }
        changes.later ||=
            isShared ||
            write.start > statement.start ||
            isRepeatedWith(write, statement, owner, scopes);
    };
    for (const binding of value.read) {
        for (const write of facts.writesOf(binding)) {
            add(write, binding.scope.node);
        }
    }
    if (value.effects.has('members')) {
        mutations(program, facts, moduleWords).forEach((write) =>
            add(write, program),
        );
    }
    return changes;
}

/** Whether calling `use` gives the function another `this` as a member. */
function losesReceiver(
    value: ShorelineNode,
    use: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    const outer = withAssertions(use, scopes);
    const parent = scopes.parentOf(outer);
    return (
        unwrapAssertions(value).type === 'MemberExpression' &&
        ((parent?.type === 'CallExpression' && parent.callee === outer) ||
            (parent?.type === 'TaggedTemplateExpression' &&
                parent.tag === outer)) &&
        !isGlobal(rootOf(value, scopes), scopes)
    );
}

/** Whether each name `value` binds with `:=` is only read after `use`. */
function namesStayBound(
    value: ShorelineNode,
    use: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return inlineNames(value).every((name) => {
        const binding = scopes.resolve(name);
        return (
            binding !== null &&
            scopes
                .references(binding)
                .every(
                    (ref) => containsSpan(value, ref) || ref.start >= use.end,
                )
        );
    });
}

/**
 * Whether the patch does the same with the value in place of the variable.
 * `moduleWords` holds the words in the names of modules.
 */
export function keepsMeaning(
    program: Program,
    target: InlineTarget,
    scopes: ScopeIndex,
    moduleWords: ReadonlySet<string>,
): boolean {
    const { declarator, statement, uses, value } = target;
    const container = scopes.parentOf(statement);
    const names = functionUses(value, scopes);
    if (!container || uses.length === 0 || names.super) {
        return false;
    }
    if (program.dialect === 'sl2' && container === program) {
        const hasAutoControl = findControlCalls(program).some(
            ({ autoBinding, call }) =>
                autoBinding !== undefined &&
                call.start >= value.start &&
                call.end <= value.end,
        );
        if (
            hasAutoControl &&
            uses.some(
                (use) => bindingAtOffset(program, use.start)?.node !== statement,
            )
        ) {
            return false;
        }
    }
    const facts = new PatchFacts(program, scopes);
    if (facts.readsNamesInText) {
        return false;
    }
    const found = evaluate([value], facts);
    const after = timeline(container, declarator.end, facts);
    const firstOf = (...effects: readonly Effect[]) =>
        Math.min(...effects.map((effect) => after.get(effect) ?? Infinity));
    const changes = changesOf(
        target,
        found,
        firstOf('changes'),
        program,
        facts,
        moduleWords,
    );
    const bound = inlineNames(value);
    const waits = suspends(value);
    const isCode = givesCode(value);
    const changesAny = found.effects.has('changes');
    const runs = changesAny || found.effects.has('modules');
    // Nothing that depends on the order of code may be between the two.
    const barrier = changesAny
        ? firstOf('changes', 'leaves', 'members', 'names')
        : firstOf('leaves');

    return uses.every((use) => {
        const path = pathTo(use, container);
        if (!path || containsSpan(declarator, use)) {
            return false;
        }
        const { deferred, nested, optional, ownThis, until } = path;
        if (
            (deferred
                ? statement.kind === 'var' || changes.later
                : use.start < statement.start || changes.from <= until) ||
            (names.own && ownThis) ||
            (waits && deferred) ||
            losesReceiver(value, use, scopes) ||
            (isCode && readsNameOrCode(use, facts))
        ) {
            return false;
        }
        const again = uses.length > 1 || deferred || path.repeats;
        if (runs && (again || optional || barrier <= until)) {
            return false;
        }
        if (
            bound.length > 0 &&
            (again || optional || nested || !namesStayBound(value, use, scopes))
        ) {
            return false;
        }
        return !again || mayBeCopied(value, use, facts);
    });
}
