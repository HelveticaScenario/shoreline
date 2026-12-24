import { parseShoreline } from '@shoreline/lang';
import type { editor, IPosition } from 'monaco-editor';
import { holesIn } from '../../../structure/holes';
import { changeBetween, settleEdit } from '../../../structure/settle';
import type { TextEdit } from '../../../structure/marks';
import type { Monaco } from '../../hooks/useCustomMonaco';
import { isSessionApplyingRemote } from '../../session/sessionBridge';
import { showEditorMessage } from '../monaco/languageServer/languageCommands';
import { PATCH_LANGUAGE } from '../monaco/patchLanguage';
import { rangeOfSpan } from '../monaco/positions';
import './structuralEdits.css';

const REFUSED = 'That paste would leave code that cannot be read.';

type Span = readonly [number, number];

/**
 * Keeps the patch in `editor` one that parses where it can be: each edit is
 * completed, with a `_` where code is missing. What nothing completes stays,
 * marked, and only a paste is taken back for it. The correction follows the
 * edit before anything is drawn, in the same undo step. Undo, writes for which
 * `isAppWrite` holds and edits by others in a session are left alone.
 */
export function keepParsing(
    editor: editor.IStandaloneCodeEditor,
    monaco: Monaco,
    isAppWrite: () => boolean,
): () => void {
    const marks = editor.createDecorationsCollection([]);
    let known: { model: editor.ITextModel; text: string } | null = null;
    let made: TextEdit[][] = [];
    let isComposing = false;

    const showMarks = () => {
        const { model, text } = known ?? {};
        const mark = (inlineClassName: string, [start, end]: Span) => ({
            options: { inlineClassName },
            range: rangeOfSpan(model!, { end, start }),
        });
        marks.set(
            model && text !== undefined
                ? [
                      ...holesIn(text).map((at) => mark('shoreline-hole', at)),
                      ...parseShoreline(text).diagnostics.map(
                          ({ end, start }) =>
                              mark('shoreline-unreadable', [start, end]),
                      ),
                  ]
                : [],
        );
    };

    /** Takes the text as it is. */
    const adopt = () => {
        const model = editor.getModel();
        made = [];
        known =
            model?.getLanguageId() === PATCH_LANGUAGE
                ? { model, text: model.getValue() }
                : null;
        showMarks();
    };

    const settle = () => {
        if (isComposing || !known || made.length === 0) {
            return;
        }
        const { model, text: before } = known;
        if (model.isDisposed() || editor.getModel() !== model) {
            return;
        }
        const after = model.getValue();
        const changes =
            made.length === 1 ? made[0] : [changeBetween(before, after)];
        const carets = (editor.getSelections() ?? [])
            .filter((selection) => selection.isEmpty())
            .map((selection) => model.getOffsetAt(selection.getPosition()));
        const { isRefused, selections, text } = settleEdit({
            after,
            before,
            carets,
            changes,
        });
        if (text !== after) {
            write(model, changeBetween(after, text));
        }
        if (selections) {
            const at = (offset: number): IPosition =>
                model.getPositionAt(offset);
            editor.setSelections(
                selections.map(([start, end]) =>
                    monaco.Selection.fromPositions(at(start), at(end)),
                ),
                // Suggestions stay open for a caret the keyboard moved.
                'keyboard',
            );
        }
        if (isRefused) {
            showEditorMessage(monaco, model.uri.toString(), REFUSED);
        }
        adopt();
    };

    const write = (model: editor.ITextModel, { from, text, to }: TextEdit) => {
        const range = rangeOfSpan(model, { end: to, start: from });
        editor.executeEdits('keyboard', [
            { forceMoveMarkers: false, range, text },
        ]);
    };

    adopt();
    const subscriptions = [
        editor.onDidChangeModel(adopt),
        editor.onDidChangeModelLanguage(adopt),
        editor.onDidCompositionStart(() => {
            isComposing = true;
        }),
        editor.onDidCompositionEnd(() => {
            isComposing = false;
            queueMicrotask(settle);
        }),
        editor.onDidChangeModelContent((event) => {
            if (
                event.isFlush ||
                event.isUndoing ||
                event.isRedoing ||
                isAppWrite() ||
                isSessionApplyingRemote()
            ) {
                adopt();
                return;
            }
            made.push(
                event.changes.map(({ rangeLength, rangeOffset, text }) => ({
                    from: rangeOffset,
                    text,
                    to: rangeOffset + rangeLength,
                })),
            );
            queueMicrotask(settle);
        }),
    ];
    return () => {
        known = null;
        marks.clear();
        subscriptions.forEach((subscription) => subscription.dispose());
    };
}
