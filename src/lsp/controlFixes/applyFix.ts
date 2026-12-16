import {
    CodeActionKind,
    type CodeAction,
} from 'vscode-languageserver-protocol';
import {
    brokenAt,
    LineIndex,
    applyEdit,
    callsIn,
    editWithin,
    isSameSpan,
    parseShoreline,
    wholeCallsAround,
    type ShorelineNode,
    type SourceSpan,
} from '@shoreline/lang';
import type { ResolvedPrettierOptions } from '../../shared/dsl/prettierOptions';
import { PLACE_CURSOR_COMMAND } from '../../shared/languageTooling';
import type { OpenDocumentState } from '../documentStore';
import { minimalTextEdits } from '../formatting';
import { versionedWorkspaceEdit } from '../lspHelpers';
import { addsSyntaxError } from '../syntaxCheck';
import type { ControlFix } from './controlFix';
import { formatPart, type FormattedPart, type FormatPicker } from './formatFix';

/** Whether `fix` adds a syntax error to the text it is in. */
function breaks(
    { parsed, text }: OpenDocumentState,
    fix: ControlFix,
    expressions: readonly ShorelineNode[],
): boolean {
    const { dialect } = parsed;
    const innermost = expressions.at(-1);
    const part =
        innermost &&
        !parseShoreline(text.slice(innermost.start, innermost.end), { dialect })
            .recovered
            ? innermost
            : (brokenAt(parsed, fix) ?? {
                  end: text.length,
                  start: 0,
              });
    const before = text.slice(part.start, part.end);
    return addsSyntaxError(
        before,
        parseShoreline(before, { dialect }).diagnostics,
        editWithin(fix, part.start),
        dialect,
    );
}

/** What `fix` leaves in `part` of a patch. */
interface FixedPart {
    part: SourceSpan;
    text: string;
    /** Where in `text` the control ends. */
    caret: number;
}

async function formatted(
    doc: OpenDocumentState,
    fix: ControlFix,
    part: FormattedPart | null,
    settings: ResolvedPrettierOptions,
): Promise<FixedPart> {
    const unformatted = { caret: fix.caretOffset, part: fix, text: fix.text };
    if (!part) {
        return unformatted;
    }
    const { dialect } = doc.parsed;
    const edit = editWithin(fix, part.start);
    const edited = applyEdit(doc.text.slice(part.start, part.end), edit);
    const control = {
        end: edit.start + fix.caretOffset,
        start: edit.start + fix.controlOffset,
    };
    const text = await formatPart(edited, control, part, settings, dialect);
    if (text === edited) {
        return unformatted;
    }
    // Formatting keeps the calls in their order.
    const callsOf = (code: string) =>
        callsIn(parseShoreline(code, { dialect }).program);
    const at = callsOf(edited).findIndex((call) => isSameSpan(call, control));
    const call = callsOf(text)[at];
    return call ? { caret: call.end, part, text } : unformatted;
}

/**
 * `fix` as an action on `doc`, with at most `limit` characters around it
 * formatted and the cursor put after its control; null when it would add a
 * syntax error.
 */
export async function controlFixAction(
    doc: OpenDocumentState,
    fix: ControlFix,
    settings: ResolvedPrettierOptions,
    picker: FormatPicker,
    limit: number,
): Promise<CodeAction | null> {
    const expressions = wholeCallsAround(doc.parsed.program, fix);
    if (breaks(doc, fix, expressions)) {
        return null;
    }
    const { caret, part, text } = await formatted(
        doc,
        fix,
        picker.pick(fix, expressions, limit),
        settings,
    );
    const from = doc.lines.positionAt(part.start);
    const { character, line } = new LineIndex(text).positionAt(caret);
    return {
        command: {
            arguments: [
                doc.uri,
                from.line + line,
                line === 0 ? from.character + character : character,
            ],
            command: PLACE_CURSOR_COMMAND,
            title: 'Place cursor after control',
        },
        edit: versionedWorkspaceEdit(doc, minimalTextEdits(doc, text, part)),
        isPreferred: fix.preferred === true,
        kind: CodeActionKind.QuickFix,
        title: fix.title,
    };
}
