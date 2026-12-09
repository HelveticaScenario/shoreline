import {
    isIdentifier,
    type Program,
    type ShorelineNode,
    type SourceSpan,
} from '../ast';
import { nameTakenMessage } from '../bindingUses';
import { firstNewError } from '../diagnostics';
import { declaredTypes } from '../nodeQueries';
import { parseShoreline, type ParseResult } from '../parser';
import { buildScopes, type ScopeIndex } from '../scope';
import { isGeneratedName } from '../spanEmitter';
import { offsetAfter, offsetBefore, type EditedText } from '../textEdit';
import { trackNameError, UNBINDABLE } from '../trackLabels';
import { validateShorelineAst, type ValidationResult } from '../validator';
import { walkAst } from '../walk';
import { isIdentifierText } from 'typescript-7/ast/scanner';

/** A patch, and what is wrong with it. */
export interface CheckedPatch {
    parsed: ParseResult;
    validation: ValidationResult;
}

export interface PatchRename {
    newName: string;
    edited: EditedText;
}

/**
 * Where the name at `offset` is once every edit is made. A shorthand property
 * becomes `key: value`, and its name is the value.
 */
function movedName(
    { edited: { edits, spans } }: PatchRename,
    offset: number,
): number {
    const moved = offsetAfter(edits, offset);
    if (moved !== null) {
        return moved;
    }
    const at = edits.findLastIndex(({ start }) => start <= offset);
    return spans[at].start + edits[at].text.lastIndexOf(' ') + 1;
}

/** Whether a rename changes one of `names`. */
function renames(
    { edited: { edits } }: PatchRename,
    names: Iterable<SourceSpan>,
): boolean {
    const starts = new Set(Array.from(names, ({ start }) => start));
    return edits.some(({ start }) => starts.has(start));
}

/** Whether a rename changes a value the top level of the patch declares. */
export function renamesTopLevel(
    { parsed }: CheckedPatch,
    rename: PatchRename,
): boolean {
    const { bindings } = buildScopes(parsed.program).root;
    return renames(
        rename,
        [...bindings.values()].map(({ node }) => node),
    );
}

/** Whether a rename changes the name of a type the patch declares. */
export function renamesType(
    { parsed }: CheckedPatch,
    rename: PatchRename,
): boolean {
    return renames(rename, declaredTypes(parsed.program));
}

/** Whether a rename changes a name the patch declares, not just a member's. */
function renamesDeclared(
    { parsed }: CheckedPatch,
    rename: PatchRename,
): boolean {
    const scopes = buildScopes(parsed.program);
    const declared: ShorelineNode[] = [];
    walkAst(parsed.program, (node) => {
        if (isIdentifier(node) && scopes.resolve(node)) {
            declared.push(node);
        }
    });
    return renames(rename, declared);
}

/** Where the declaration is of what each name means, or null for a global's. */
function meanings(program: Program, scopes: ScopeIndex) {
    const out = new Map<number, number | null>();
    walkAst(program, (node) => {
        if (isIdentifier(node)) {
            const declared = scopes.resolve(node)?.node.start ?? null;
            // A shorthand property's key and value are at one place.
            out.set(node.start, declared ?? out.get(node.start) ?? null);
        }
    });
    return out;
}

/** The places of the names that read `name` and that the patch does not declare. */
function undeclaredUses(
    program: Program,
    scopes: ScopeIndex,
    name: string,
): Set<number> {
    const out = new Set<number>();
    walkAst(program, (node) => {
        if (isIdentifier(node) && node.name === name && !scopes.resolve(node)) {
            out.add(node.start);
        }
    });
    return out;
}

/**
 * The places of the names that read the new name, which the patch does not
 * declare, and that the renamed declaration gives a meaning to.
 */
function claimedUses(
    patch: CheckedPatch,
    rename: PatchRename,
    renamed: ParseResult,
): Set<number> {
    const uses = undeclaredUses(
        patch.parsed.program,
        buildScopes(patch.parsed.program),
        rename.newName,
    );
    const after = meanings(renamed.program, buildScopes(renamed.program));
    return new Set(
        [...uses].filter(
            (use) => (after.get(movedName(rename, use)) ?? null) !== null,
        ),
    );
}

/**
 * Whether the rename gives a meaning to names that read the new name, which
 * the patch does not declare. They read a global, if there is one.
 */
export function claimsUndeclared(
    patch: CheckedPatch,
    rename: PatchRename,
    renamed: ParseResult,
): boolean {
    return claimedUses(patch, rename, renamed).size > 0;
}

/** How many names the scopes of a patch declare. */
function declaredCount({ all }: ScopeIndex): number {
    return [...all].reduce((sum, { bindings }) => sum + bindings.size, 0);
}

/** Whether a name is lost, or means something else, once the rename is made. */
function changesMeaning(
    patch: CheckedPatch,
    rename: PatchRename,
    renamed: ParseResult,
): boolean {
    const scopes = buildScopes(patch.parsed.program);
    const renamedScopes = buildScopes(renamed.program);
    if (declaredCount(renamedScopes) < declaredCount(scopes)) {
        return true;
    }
    const after = meanings(renamed.program, renamedScopes);
    const claimed = claimedUses(patch, rename, renamed);
    for (const [name, before] of meanings(patch.parsed.program, scopes)) {
        if (claimed.has(name)) {
            continue;
        }
        const meaning = after.get(movedName(rename, name));
        const expected = before === null ? null : movedName(rename, before);
        if (meaning !== undefined && meaning !== expected) {
            return true;
        }
    }
    return false;
}

/**
 * Names an error by its kind and place, as what it says can hold a name. A
 * place is an offset of the patch as it was, where an edit's is its start, or
 * null in generated code.
 */
export function errorKey(code: number | string, place: number | null): string {
    return `${code}@${place}`;
}

/** The place of what was at `offset`. */
export function editedStart(
    { edited: { edits } }: PatchRename,
    offset: number,
): number {
    return (
        edits.find(({ end, start }) => start <= offset && offset < end)
            ?.start ?? offset
    );
}

/** The patch once every edit is made. */
export function renamedPatch({ edited }: PatchRename): ParseResult {
    return parseShoreline(edited.text, { cache: false });
}

/**
 * Why a rename to `renamed` would leave the patch broken or mean something
 * else, as far as its text tells.
 */
export function renameProblem(
    patch: CheckedPatch,
    rename: PatchRename,
    renamed: ParseResult,
): string | null {
    const { edited, newName } = rename;
    if (isGeneratedName(newName)) {
        return `${newName} cannot be used here: Shoreline keeps names that start this way for itself`;
    }
    if (
        renames(
            rename,
            patch.validation.validTracks.map(({ name }) => name),
        )
    ) {
        const error = trackNameError(newName);
        if (error !== null) {
            return error;
        }
        if (patch.validation.validTrackByName.has(newName)) {
            return `There is already a track named ${newName}`;
        }
    }
    const replacesName = edited.edits.some(({ end, start }) =>
        isIdentifierText(patch.parsed.source.slice(start, end)),
    );
    if (replacesName && !isIdentifierText(newName)) {
        return `${newName} is not a name. A name is one word that does not start with a digit`;
    }
    if (UNBINDABLE.has(newName) && renamesDeclared(patch, rename)) {
        return `${newName} cannot be used here: it is a word of JavaScript's own`;
    }
    const { diagnostics } = validateShorelineAst(renamed);
    const error = firstNewError(
        patch.validation.diagnostics.map(({ code, start }) =>
            errorKey(code, editedStart(rename, start)),
        ),
        diagnostics,
        ({ code, start }) => errorKey(code, offsetBefore(edited, start)),
    );
    if (error) {
        return error.message === nameTakenMessage(newName)
            ? alreadyTaken(newName)
            : `${newName} cannot be used here: ${error.message}`;
    }
    return changesMeaning(patch, rename, renamed)
        ? alreadyTaken(newName)
        : null;
}

export function alreadyTaken(newName: string): string {
    return `${newName} already names something else here`;
}
