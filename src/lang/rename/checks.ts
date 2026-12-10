import { isIdentifier } from '../ast';
import { declaredTypes } from '../nodeQueries';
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

/**
 * Whether a rename gives the new name to a value or a type the patch declares.
 * A shorthand property that becomes `key: value` keeps its value's name.
 */
function renamesDeclared(
    { parsed }: CheckedPatch,
    { edited: { edits }, newName }: PatchRename,
): boolean {
    const scopes = buildScopes(parsed.program);
    const declared = new Set(
        declaredTypes(parsed.program).map(({ start }) => start),
    );
    walkAst(parsed.program, (node) => {
        if (isIdentifier(node) && scopes.resolve(node)) {
            declared.add(node.start);
        }
    });
    return edits.some(
        ({ start, text }) => text === newName && declared.has(start),
    );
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
    const trackNames = new Set(
        patch.validation.validTracks.map(({ name }) => name.start),
    );
    if (edited.edits.some(({ start }) => trackNames.has(start))) {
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
