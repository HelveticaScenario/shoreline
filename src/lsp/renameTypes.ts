import { SpanMapFeature } from 'typescript-7/ast';
import { SymbolFlags, type Diagnostic } from 'typescript-7/async';
import {
    alreadyTaken,
    claimsUndeclared,
    editedStart,
    errorKey,
    firstNewError,
    lowerShoreline,
    offsetBefore,
    renamesTopLevel,
    renamesType,
    toPatchSpan,
    type LoweredResult,
    type ParseResult,
    validateShorelineAst,
    type PatchRename,
} from '@shoreline/lang';
import { REFACTOR_TIMEOUT_MS, type CheckerContext } from './checker';
import type { OpenDocumentState } from './documentStore';
import { currentTypeErrors, errorKind, typeErrorsWith } from './editCheck';
import { renamedTypes } from './expectedTypes';
import type { RequestContext } from './serverServices';
import { isLibraryName } from './tscQuery';

/**
 * Writes an expected type with the patch's own type renamed, as the rename
 * writes the patch.
 */
function typeRenamer(
    doc: OpenDocumentState,
    rename: PatchRename,
): (type: string) => string {
    const [edit] = rename.edited.edits;
    if (!edit || !renamesType(doc, rename)) {
        return (type) => type;
    }
    const old = doc.text.slice(edit.start, edit.end).replaceAll('$', '\\$');
    const name = new RegExp(`(?<![\\w$.])${old}(?![\\w$])`, 'g');
    return (type) => type.replace(name, () => rename.newName);
}

/** The first error that the type checker finds in `renamed` alone. */
async function newTypeError(
    context: CheckerContext,
    doc: OpenDocumentState,
    rename: PatchRename,
    renamed: ParseResult,
): Promise<Diagnostic | undefined> {
    const validation = validateShorelineAst(renamed);
    const after = lowerShoreline(
        renamed,
        'check',
        validation,
        renamedTypes(doc, validation, typeRenamer(doc, rename)),
    );
    const [known, errors] = await Promise.all([
        currentTypeErrors(context),
        typeErrorsWith(context, after.code),
    ]);
    const keyOf = (
        { spanMap }: LoweredResult,
        error: Diagnostic,
        toPatch: (offset: number) => number,
    ) => {
        const { end, pos: start } = error;
        const place = toPatchSpan(spanMap, { end, start });
        return errorKey(errorKind(error), place && toPatch(place.span.start));
    };
    return firstNewError(
        known.map((error) =>
            keyOf(doc.lowered, error, (at) => editedStart(rename, at)),
        ),
        errors ?? [],
        (error) => keyOf(after, error, (at) => offsetBefore(rename.edited, at)),
    );
}

/** The global value or the type that already has the new name, if any. */
async function takenProblem(
    context: CheckerContext,
    doc: OpenDocumentState,
    rename: PatchRename,
    renamed: ParseResult,
    libPath: string,
): Promise<string | null> {
    const { checker, sourceFile } = context;
    const {
        edited: { edits },
        newName,
    } = rename;
    const topLevel = renamesTopLevel(doc, rename);
    const [isTaken, ...types] = await Promise.all([
        topLevel || claimsUndeclared(doc, rename, renamed)
            ? isLibraryName(context, newName, libPath)
            : false,
        ...(renamesType(doc, rename) ? edits : []).map(({ start }) =>
            checker.resolveName(newName, SymbolFlags.Type, {
                document: sourceFile.fileName,
                position: context.toVirtual(start, SpanMapFeature.Rename) ?? 0,
            }),
        ),
    ]);
    if (isTaken) {
        return topLevel
            ? `${newName} is already taken by a global`
            : alreadyTaken(newName);
    }
    return types.some((symbol) => symbol) ? alreadyTaken(newName) : null;
}

/**
 * Why a rename to `renamed` would leave the patch broken or mean something
 * else, as far as the type checker tells.
 */
export async function renameTypeProblem(
    { services, signal }: RequestContext,
    doc: OpenDocumentState,
    rename: PatchRename,
    renamed: ParseResult,
): Promise<string | null> {
    return services.checker.withChecker(
        doc,
        { signal, timeoutMs: REFACTOR_TIMEOUT_MS },
        async (context) => {
            const taken = await takenProblem(
                context,
                doc,
                rename,
                renamed,
                services.paths.libPath,
            );
            if (taken !== null) {
                return taken;
            }
            const error = await newTypeError(context, doc, rename, renamed);
            return error
                ? `${rename.newName} cannot be used here: ${error.text}`
                : null;
        },
    );
}
