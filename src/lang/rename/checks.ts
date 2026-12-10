import type { ParseResult } from '../parser';
import { isGeneratedName } from '../spanEmitter';
import type { EditedText } from '../textEdit';
import { trackNameError } from '../trackLabels';
import type { ValidationResult } from '../validator';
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
    return null;
}
