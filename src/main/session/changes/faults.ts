import {
    buildScopes,
    callArguments,
    canBePicture,
    isIdentifier,
    isInlineBindingExpression,
    isTrackStatement,
    type Misfit,
    misfitsIn,
    moduleNames,
    type PatchSlotKind,
    type PatchSlotNode,
    pictureNumberOf,
    signedNumericLiteral,
    type SourceSpan,
    stringLiteral,
    type TrackStatement,
    unwrapAssertions,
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
    const isDeclared = (name: string) =>
        versions.some((each) => declaringIn(each, name));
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
                isDeclared(name) || isBoundIn(idAt(patch, span), name),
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

const TRACK_KINDS: ReadonlySet<PatchSlotKind> = new Set([
    'bus',
    'group',
    'track',
]);

/** What a label ends in, or `$trackTap` or `$v.src` reads, which no `const` is. */
const trackCalled = (name: string) => `track ${name}`;
const pictureCalled = (number: number) => `picture ${number}`;

/** The statement that gives a name its meaning in a patch, if one does. */
export function declaringIn(
    { tree }: Patch,
    name: string,
): SourceSpan | undefined {
    const { program } = tree.parsed;
    const slot = tree.slots.find(
        ({ declaredNames, kind, name: own }) =>
            declaredNames.includes(name) ||
            (own !== null &&
                TRACK_KINDS.has(kind) &&
                [own, trackCalled(own)].includes(name)),
    );
    const playsInto = ({ label: { parsed } }: TrackStatement) => {
        const number = pictureNumberOf(parsed);
        return number !== null && pictureCalled(number) === name;
    };
    return (
        slot?.span ??
        program.body
            .filter(isTrackStatement)
            .find(
                (track) =>
                    playsInto(track) &&
                    (track.loose ||
                        canBePicture(track.body, buildScopes(program))),
            )
    );
}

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

/**
 * The names used that nothing in the patch declares, with the groups that labels
 * end in, the tracks that `$trackTap` reads and the pictures that `$v.src` does.
 */
function unknownIn(patch: Patch): Named[] {
    const { program } = patch.tree.parsed;
    const scopes = buildScopes(program);
    const names: Named[] = [];
    const reads: Named[] = [];
    walkAst(program, (node) => {
        if (
            node.type === 'Identifier' &&
            scopes.meaningOf(node) !== null &&
            !isBuiltIn(node.name) &&
            !scopes.resolve(node)
        ) {
            names.push({ name: node.name, span: node });
        } else if (node.type === 'CallExpression') {
            const [at] = callArguments(node);
            const read = at && unwrapAssertions(at);
            const { direct } = moduleNames(node.callee, scopes);
            const number =
                direct === '$v.src' ? signedNumericLiteral(read) : null;
            const name = direct === '$trackTap' ? stringLiteral(read) : null;
            if (number !== null) {
                reads.push({ name: pictureCalled(number), span: at });
            } else if (name !== null) {
                // The mixer shows an underscore as a space.
                const called = trackCalled(name.replaceAll(' ', '_'));
                reads.push({ name: called, span: at });
            }
        } else if (isTrackStatement(node)) {
            const { parsed, ...label } = node.label;
            if (parsed.group !== null) {
                const span = node.suffix ?? label;
                reads.push({ name: trackCalled(parsed.group), span });
            }
        }
    });
    return [...names, ...reads.filter(({ name }) => !declaringIn(patch, name))];
}
