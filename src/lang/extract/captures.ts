import type {
    Identifier,
    ShorelineNode,
    SourceSpan,
    TSTypeParameter,
} from '../ast';
import { evaluate } from '../effects/effects';
import { isSetAt, type NameUses } from '../effects/nameUses';
import type { PatchFacts } from '../effects/patchFacts';
import { functionUses, inlineNames } from '../effects/values';
import {
    isFunction,
    isNamedBy,
    isTypeNode,
    LOOP_TYPES,
    NAME_PART,
} from '../nodeQueries';
import { suspends } from '../runOrder';
import type { Binding, ScopeIndex } from '../scope';
import { containsSpan } from '../spans';
import { walkAst, type PlacedNode } from '../walk';
import { isVisibleIn, listedStatement } from './place';
import type { StatementRange } from './selection';

/** What `break` can end. */
const BREAKABLE_TYPES = new Set([...LOOP_TYPES, 'SwitchStatement']);

/** Whether `code` means something else in a function of its own. */
export function needsItsFunction(
    code: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return (
        suspends(code) ||
        Object.values(functionUses(code, scopes)).includes(true)
    );
}

/** Whether `code` gives a name with `:=` that code outside it uses. */
function bindsForOthers(
    code: ShorelineNode,
    uses: NameUses,
    span: SourceSpan = code,
): boolean {
    return inlineNames(code).some((id) => {
        const binding = uses.scopes.resolve(id);
        return !!binding && uses.isUsedOutside(binding, span);
    });
}

/** Whether `use` is in a function inside what `holds` it. */
function isInFunction(
    use: ShorelineNode,
    scopes: ScopeIndex,
    holds: (around: ShorelineNode) => boolean,
): boolean {
    let around = scopes.parentOf(use);
    while (around && holds(around)) {
        if (isFunction(around)) {
            return true;
        }
        around = scopes.parentOf(around);
    }
    return false;
}

/** Whether `use` runs in a function inside `code`, perhaps later. */
function runsLater(
    use: ShorelineNode,
    code: ShorelineNode,
    scopes: ScopeIndex,
): boolean {
    return isInFunction(use, scopes, (around) => containsSpan(code, around));
}

/** Whether `use` of `binding` is in a function inside the one it belongs to. */
function isInInnerFunction(
    use: ShorelineNode,
    { scope }: Binding,
    scopes: ScopeIndex,
): boolean {
    return isInFunction(use, scopes, (around) => around !== scope.node);
}

function typeParameterNames(
    { path }: PlacedNode,
    from: number,
): TSTypeParameter[] {
    return path.slice(from).flatMap(({ node }) => {
        const list = 'typeParameters' in node ? node.typeParameters : null;
        return list?.type === 'TSTypeParameterDeclaration' ? list.params : [];
    });
}

const mentions = (text: string, name: string): boolean =>
    new RegExp(
        `(?<!${NAME_PART})${name.replace(/\$/g, '\\$')}(?!${NAME_PART})`,
        'u',
    ).test(text);

/** What a function made of a value takes. */
interface Captures {
    /** The names it takes, each with a use of it in the value. */
    params: { name: string; use: Identifier }[];
    /** The type parameters of `texts` and of the value, as they are written. */
    typeParameters(texts: readonly string[]): { name: string; text: string }[];
}

/**
 * What a function before the statement around `value` has to be given to run
 * `value`, or null when calling it there would not do the same.
 */
export function capturesOf(
    value: PlacedNode,
    source: string,
    uses: PatchFacts,
): Captures | null {
    const { node, path } = value;
    const { scopes } = uses;
    const { inside, list } = listedStatement(value);
    if (needsItsFunction(node, scopes) || bindsForOthers(node, uses)) {
        return null;
    }
    const params = new Map<Binding, Identifier>();
    const { effects } = evaluate([node], uses);
    for (const use of uses.usedIn(node)) {
        const binding = scopes.resolve(use)!;
        if (isVisibleIn(list, binding, scopes)) {
            // Outside a class, its name has no value until all of it is made.
            if (
                binding.kind === 'class' &&
                inside.some((step) => isNamedBy(step.node, binding.node))
            ) {
                return null;
            }
            continue;
        }
        const writes = uses.writesTo(binding);
        if (
            writes.some((name) => containsSpan(node, name)) ||
            (uses.changes(binding) && runsLater(use, node, scopes)) ||
            (effects.has('changes') &&
                writes.some((name) =>
                    isInInnerFunction(name, binding, scopes),
                )) ||
            !isSetAt(binding, node, scopes)
        ) {
            return null;
        }
        params.set(binding, params.get(binding) ?? use);
    }

    const from = path.findLastIndex((step) => step.node === list);
    const declared = typeParameterNames(value, from);
    return {
        params: [...params].map(([{ name }, use]) => ({ name, use })),
        typeParameters(texts) {
            const wanted: { name: string; text: string }[] = [];
            let text = [...texts, ...typeTexts(node, source)].join('\n');
            for (const param of declared.toReversed()) {
                const name = param.name;
                if (mentions(text, name)) {
                    const own = source.slice(param.start, param.end);
                    wanted.unshift({ name, text: own });
                    text += `\n${own}`;
                }
            }
            return wanted;
        },
    };
}

/** The types written in `code`. */
function typeTexts(code: ShorelineNode, source: string): string[] {
    const texts: string[] = [];
    walkAst(code, (node) => {
        if (isTypeNode(node)) {
            texts.push(source.slice(node.start, node.end));
            return false;
        }
    });
    return texts;
}

/** Whether `statement` can only stand in the function or list it is in. */
function staysInPlace(statement: ShorelineNode): boolean {
    let found = false;
    walkAst(statement, (node, _parent, _key, path) => {
        const isIn = (types: ReadonlySet<string>) =>
            path.some((step) => types.has(step.node.type));
        switch (node.type) {
            case 'BreakStatement':
                found ||= !isIn(BREAKABLE_TYPES);
                break;
            case 'ContinueStatement':
                found ||= !isIn(LOOP_TYPES);
                break;
            case 'ReturnStatement':
            case 'LabeledStatement':
            case 'TrackStatement':
            case 'ValueBindingStatement':
                found = true;
                break;
        }
        found ||=
            /^(?:Import|Export|TSImportEquals|TSExport)/.test(node.type) ||
            (node.type === 'ExpressionStatement' &&
                node.directive !== undefined);
        return !found && !isFunction(node);
    });
    return found;
}

/**
 * The names that `range` declares for the code after it, or null when a
 * function made of it would not do the same.
 */
export function namesDeclaredBy(
    range: StatementRange,
    uses: NameUses,
): Binding[] | null {
    const { list, statements } = range;
    const { scopes } = uses;
    if (
        statements.some(
            (statement) =>
                staysInPlace(statement) ||
                needsItsFunction(statement, scopes) ||
                bindsForOthers(statement, uses, range),
        )
    ) {
        return null;
    }
    const names: Binding[] = [];
    for (const scope of scopes.scopesAround(list)) {
        for (const binding of scope.bindings.values()) {
            if (
                !containsSpan(range, binding.node) ||
                !uses.isUsedOutside(binding, range)
            ) {
                continue;
            }
            if (
                (binding.kind !== 'const' && binding.kind !== 'let') ||
                uses.changes(binding)
            ) {
                return null;
            }
            names.push(binding);
        }
    }
    return names.sort((a, b) => a.node.start - b.node.start);
}
