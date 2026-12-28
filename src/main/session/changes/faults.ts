import {
    buildScopes,
    isIdentifier,
    isInlineBindingExpression,
    type Misfit,
    misfitsIn,
    type PatchSlotNode,
    type SourceSpan,
    walkAst,
} from '@shoreline/lang';
import { NOBODY, type State, textOf, updateOf } from './changes';
import { type Patch, readPatch } from './patches';

/** Something that cannot play. */
export interface Fault {
    readonly name: string | null;
    readonly span: SourceSpan;
    /** The statement of the same name that it cannot play beside. */
    readonly twin?: PatchSlotNode;
}

/**
 * What cannot play: text that does not parse, names nothing declares, what is
 * left of the entries of an array without the one before them, options or a call
 * beside the ones that someone else took out, and an option without its braces.
 */
export function faultsIn(state: State, patch: Patch): Fault[] {
    if (patch.broken.length > 0) {
        return patch.broken.map((span) => ({ name: null, span }));
    }
    const versions = [
        state.playing,
        textOf(state),
        ...[NOBODY, ...othersIn(state)].map((each) =>
            updateOf(state, ({ owner }) => owner === each),
        ),
    ].map(readPatch);
    const known = new Set(versions.flatMap(declaredIn));
    const isBoundIn = (id: string | undefined, name: string) =>
        versions.some((each) =>
            boundIn(each).some(
                (bound) => bound.name === name && idAt(each, bound.span) === id,
            ),
        );
    const old = readPatch(state.playing);
    const live = readPatch(textOf(state));
    const keyOf = (each: Patch, { kind, span }: Misfit) =>
        `${kind} ${idAt(each, span)}`;
    // What a statement has in the text everyone sees, or plays with, is meant.
    const meant = new Set(
        [live, old].flatMap((each) =>
            misfitsIn(each.tree.parsed).map((misfit) => keyOf(each, misfit)),
        ),
    );
    return [
        ...misfitsIn(patch.tree.parsed)
            .filter((misfit) => !meant.has(keyOf(patch, misfit)))
            .map(({ span }) => ({ name: null, span })),
        ...unknownIn(patch).filter(
            ({ name, span }) =>
                known.has(name) || isBoundIn(idAt(patch, span), name),
        ),
        // Two statements of one name, where only one of them plays.
        ...patch.tree.slots.flatMap(({ id, name, span }) =>
            name !== null && id.includes('#') && !old.tree.byId.has(id)
                ? [{ name: null, span, twin: twinOf(patch, name, span) }]
                : [],
        ),
    ];
}

/** Everyone who holds a change. */
export const othersIn = ({ changes }: State) =>
    [...new Set(changes.map(({ owner }) => owner))].filter(
        (owner) => owner !== NOBODY,
    );

/** The statement of a name that is not the one in a span. */
const twinOf = ({ tree }: Patch, name: string, { start }: SourceSpan) =>
    tree.slots.find((slot) => slot.name === name && slot.span.start !== start);

const declaredIn = ({ tree }: Patch) =>
    tree.slots.flatMap(({ declaredNames }) => declaredNames);

/** The statement that some code is in. */
export const idAt = ({ tree }: Patch, { start }: SourceSpan) =>
    tree.slots.find(({ span }) => span.start <= start && start < span.end)?.id;

export interface Named {
    readonly name: string;
    readonly span: SourceSpan;
}

/** The names that `:=` gives values inside statements, and those values. */
export function boundIn({ tree }: Patch): Named[] {
    const found: Named[] = [];
    walkAst(tree.parsed.program, (node) => {
        if (isInlineBindingExpression(node) && isIdentifier(node.id)) {
            found.push({ name: node.id.name, span: node });
        }
    });
    return found;
}

/** Names there is always something behind, whoever else declares one. */
const isBuiltIn = (name: string) => name.startsWith('$') || name in globalThis;

/** The names used that nothing in the patch declares. */
function unknownIn({ tree }: Patch): Named[] {
    const { program } = tree.parsed;
    const scopes = buildScopes(program);
    const found: Named[] = [];
    walkAst(program, (node) => {
        if (
            node.type === 'Identifier' &&
            scopes.meaningOf(node) !== null &&
            !isBuiltIn(node.name) &&
            !scopes.resolve(node)
        ) {
            found.push({ name: node.name, span: node });
        }
    });
    return found;
}
