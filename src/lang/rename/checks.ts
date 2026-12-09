import { isIdentifier, type ShorelineNode, type SourceSpan } from '../ast';
import type { ParseResult } from '../parser';
import { buildScopes } from '../scope';
import { isGeneratedName } from '../spanEmitter';
import type { EditedText } from '../textEdit';
import { KEYWORDS, trackNameError, UNBINDABLE } from '../trackLabels';
import type { ValidationResult } from '../validator';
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

/** Whether a rename changes one of `names`. */
function renames(
    { edited: { edits } }: PatchRename,
    names: Iterable<SourceSpan>,
): boolean {
    const starts = new Set(Array.from(names, ({ start }) => start));
    return edits.some(({ start }) => starts.has(start));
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

/** Why the new name of a rename cannot be written where the rename puts it. */
export function renameProblem(
    patch: CheckedPatch,
    rename: PatchRename,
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
    if (
        (UNBINDABLE.has(newName) || KEYWORDS.has(newName)) &&
        renamesDeclared(patch, rename)
    ) {
        return `${newName} cannot be used here: it is a word of JavaScript's own`;
    }
    return null;
}
