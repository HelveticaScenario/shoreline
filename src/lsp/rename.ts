import {
    LSPErrorCodes,
    ResponseError,
    type PrepareRenameParams,
    type Range,
    type RenameParams,
    type ServerCapabilities,
    type TextEdit,
    type WorkspaceEdit,
} from 'vscode-languageserver-protocol';
import { SpanMapFeature } from 'typescript-7/ast';
import {
    applyEdits,
    isGeneratedName,
    renameProblem,
    valueBindingNameError,
    valueBindingVarName,
    type PatchRename,
} from '@shoreline/lang';
import {
    toPatchRange,
    toVirtualPosition,
    type OpenDocumentState,
} from './documentStore';
import { offsetRangeFromLspRange, versionedWorkspaceEdit } from './lspHelpers';
import { hasCode } from './responseError';
import type { RequestContext } from './serverServices';
import { askTsc, inPatch, openDocumentAt } from './tscQuery';

const NOTHING_TO_RENAME = 'There is no name to rename here';
const NOT_OF_THE_PATCH = 'Only a name the patch declares can be renamed';

export const RENAME_CAPABILITIES: ServerCapabilities = {
    renameProvider: { prepareProvider: true },
};

function refused(reason: string): ResponseError {
    return new ResponseError(LSPErrorCodes.RequestFailed, reason);
}

/** Refuses a place after the name in a track's label. */
function checkSuffix({ validation }: OpenDocumentState, offset: number): void {
    const track = validation.validTracks.find(
        ({ label, name }) => name.end < offset && offset <= label.end,
    );
    if (!track || offset < track.label.start) {
        return;
    }
    const { group } = track.label.parsed;
    if (group === null) {
        throw refused("Rename a track from its name, not its label's channel");
    }
    if (!validation.validTrackByName.has(group)) {
        throw refused(`There is no track named ${group}`);
    }
}

async function openForRename(
    ctx: RequestContext,
    params: PrepareRenameParams,
): Promise<{ doc: OpenDocumentState; position: Range['start'] } | null> {
    const at = openDocumentAt(ctx, params);
    if (!at) {
        return null;
    }
    const { doc, offset } = at;
    checkSuffix(doc, offset);
    const position = toVirtualPosition(
        doc,
        params.position,
        SpanMapFeature.Rename,
        true,
    );
    if (!position) {
        throw refused(NOTHING_TO_RENAME);
    }
    return { doc, position };
}

export async function handlePrepareRename(
    ctx: RequestContext,
    params: PrepareRenameParams,
): Promise<{ range: Range; placeholder: string } | null> {
    const at = await openForRename(ctx, params);
    if (!at) {
        return null;
    }
    const { doc, position } = at;
    const [answer, definitions] = await Promise.all([
        askTsc<{ range: Range } | Range>(ctx, doc, 'prepareRename', {
            position,
        }),
        askTsc<{ targetUri: string }[]>(ctx, doc, 'definition', { position }),
    ]).catch((err: unknown) => {
        throw hasCode(err, LSPErrorCodes.RequestFailed)
            ? refused(
                  err.message.includes('standard')
                      ? NOT_OF_THE_PATCH
                      : NOTHING_TO_RENAME,
              )
            : err;
    });
    if (
        definitions?.length &&
        !definitions.some((d) => d.targetUri === doc.virtualUri)
    ) {
        throw refused(NOT_OF_THE_PATCH);
    }
    const range =
        answer &&
        toPatchRange(
            doc,
            'range' in answer ? answer.range : answer,
            SpanMapFeature.Rename,
        );
    if (!range) {
        throw refused(NOTHING_TO_RENAME);
    }
    const { end, start } = offsetRangeFromLspRange(doc.lines, range);
    return { placeholder: doc.text.slice(start, end), range };
}

/** tsc's edits in the patch, once each. A name in generated code needs none. */
function editsInPatch(
    ctx: RequestContext,
    doc: OpenDocumentState,
    edit: WorkspaceEdit,
): TextEdit[] {
    const files = Object.entries(edit.changes ?? {});
    if (files.some(([uri]) => uri !== doc.virtualUri)) {
        throw refused(NOT_OF_THE_PATCH);
    }
    const edits = files.flatMap(([, changes]) => changes);
    return inPatch(doc, edits, SpanMapFeature.Rename);
}

export async function handleRename(
    ctx: RequestContext,
    params: RenameParams,
): Promise<WorkspaceEdit | null> {
    const at = await openForRename(ctx, params);
    if (!at) {
        return null;
    }
    const { doc, position } = at;
    const { newName } = params;
    const prepared =
        doc.parsed.dialect === 'sl2'
            ? await handlePrepareRename(ctx, params)
            : null;
    const isValueBinding = prepared?.placeholder.startsWith('~') === true;

    let tscNewName = newName;
    let patchNewName = newName;
    if (prepared && isValueBinding) {
        const bare = newName.startsWith('~') ? newName.slice(1) : newName;
        const nameErr = valueBindingNameError(bare);
        if (nameErr !== null) {
            throw refused(nameErr);
        }
        if (isGeneratedName(bare)) {
            throw refused(`\`~${bare}\` is a reserved internal name`);
        }
        if (
            `~${bare}` !== prepared.placeholder &&
            doc.validation.validValueBindingByName.has(bare)
        ) {
            throw refused(`\`~${bare}\` is already declared`);
        }
        tscNewName = valueBindingVarName(bare);
        patchNewName = `~${bare}`;
    }

    const answer = await askTsc<WorkspaceEdit>(ctx, doc, 'rename', {
        newName: tscNewName,
        position,
    });
    if (!answer) {
        if (!prepared) {
            // Only tsc's answer to a prepared rename says what is wrong.
            await handlePrepareRename(ctx, params);
        }
        throw refused(NOTHING_TO_RENAME);
    }
    const edits = editsInPatch(ctx, doc, answer).map((edit) =>
        isValueBinding ? { ...edit, newText: patchNewName } : edit,
    );
    if (isValueBinding) {
        return versionedWorkspaceEdit(doc, edits);
    }
    const rename: PatchRename = {
        edited: applyEdits(
            doc.text,
            edits.map(({ newText, range }) => ({
                ...offsetRangeFromLspRange(doc.lines, range),
                text: newText,
            })),
        ),
        newName,
    };
    if (rename.edited.text === doc.text) {
        return versionedWorkspaceEdit(doc, []);
    }
    const problem = renameProblem(doc, rename);
    if (problem) {
        throw refused(problem);
    }
    return versionedWorkspaceEdit(doc, edits);
}
