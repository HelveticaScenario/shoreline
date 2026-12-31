import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { LinesLayout } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/viewLayout/linesLayout';
import type { editor, IDisposable, IRange } from 'monaco-editor';
import type { Monaco } from '../../../hooks/useCustomMonaco';
import { realTextModel } from '../../../app/__tests__/textModel';
import { rangeOfSpan } from '../positions';

const LINE_HEIGHT = 20;
const LINES_DELETED = 3;
const LINES_INSERTED = 4;

export const monaco = {
    editor: {
        InjectedTextCursorStops: { Left: 1 },
        OverviewRulerLane: { Left: 1 },
        TrackedRangeStickiness: {
            GrowsOnlyWhenTypingAfter: 3,
            NeverGrowsWhenTypingAtEdges: 1,
        },
    },
    Uri: URI,
} as unknown as Monaco;

/** An edit of the text, in the offsets from before it. */
interface TextEdit {
    at: number;
    end?: number;
    text: string;
}

interface RawChange {
    changeType: number;
    fromLineNumber: number;
    toLineNumber: number;
}

/** The listeners of one of the editor's events. */
function eventOf<T>() {
    const listeners = new Set<(event: T) => void>();
    return {
        fire: (event: T) => listeners.forEach((listener) => listener(event)),
        listeners,
        on: (listener: (event: T) => void): IDisposable => {
            listeners.add(listener);
            return { dispose: () => listeners.delete(listener) };
        },
    };
}

/** Monaco's own text model at `path`, with its own layout of the lines. */
function documentOf(path: string, source: string) {
    const { model } = realTextModel(source, `file://${path}.mts`);
    const layout = new LinesLayout(model.getLineCount(), LINE_HEIGHT, 0, 0, []);
    const viewModel = {
        emitContentChangeEvent: () => {},
        onDidChangeContentOrInjectedText: (event: {
            rawContentChangedEvent?: { changes: RawChange[] };
        }) => {
            const changes = event.rawContentChangedEvent?.changes ?? [];
            for (const each of changes) {
                const { changeType, fromLineNumber, toLineNumber } = each;
                if (changeType === LINES_INSERTED) {
                    layout.onLinesInserted(fromLineNumber, toLineNumber);
                } else if (changeType === LINES_DELETED) {
                    layout.onLinesDeleted(fromLineNumber, toLineNumber);
                }
            }
        },
    };
    (
        model as unknown as { registerViewModel(view: unknown): void }
    ).registerViewModel(viewModel);
    return { layout, model };
}

/**
 * An editor on Monaco's own text model and line layout that draws nothing. It
 * tells its listeners of an edit once the caret has moved, as Monaco does.
 */
export function layoutEditor(source: string, path = '/song.sl') {
    let shown = documentOf(path, source);
    let zones = new Map<string, editor.IViewZone>();
    let caretLine = 1;
    let scrollTop = 0;
    const contentChanged = eventOf<editor.IModelContentChangedEvent>();
    const modelChanged = eventOf<void>();

    const ed = {
        applyFontInfo: () => {},
        changeViewZones: (
            change: (accessor: editor.IViewZoneChangeAccessor) => void,
        ) =>
            shown.layout.changeWhitespace((whitespace) =>
                change({
                    addZone: (zone) => {
                        const id = whitespace.insertWhitespace(
                            zone.afterLineNumber,
                            zone.ordinal ?? 0,
                            LINE_HEIGHT,
                            0,
                        );
                        zones.set(id, zone);
                        return id;
                    },
                    layoutZone: (id) =>
                        whitespace.changeOneWhitespace(
                            id,
                            zones.get(id)!.afterLineNumber,
                            LINE_HEIGHT,
                        ),
                    removeZone: (id) => {
                        whitespace.removeWhitespace(id);
                        zones.delete(id);
                    },
                }),
            ),
        createDecorationsCollection: () => {
            let ids: string[] = [];
            const set = (decorations: editor.IModelDeltaDecoration[]) => {
                ids = shown.model.deltaDecorations(ids, decorations);
                return ids;
            };
            return {
                clear: () => void set([]),
                getRange: (i: number) =>
                    shown.model.getDecorationRange(ids[i] ?? ''),
                set,
            };
        },
        getDomNode: () => null,
        getModel: () => shown.model,
        getPosition: () => ({ column: 1, lineNumber: caretLine }),
        getScrollTop: () => scrollTop,
        getTopForLineNumber: (line: number) =>
            shown.layout.getVerticalOffsetForLineNumber(line),
        getVisibleRanges: () => [
            {
                endLineNumber: shown.model.getLineCount(),
                startLineNumber:
                    shown.layout.getLineNumberAtOrAfterVerticalOffset(
                        scrollTop,
                    ),
            },
        ],
        onDidChangeModel: modelChanged.on,
        onDidChangeModelContent: contentChanged.on,
        setScrollTop: (top: number) => {
            scrollTop = Math.max(0, top);
        },
    } as unknown as editor.IStandaloneCodeEditor;

    /** Lands `edits` as one step, leaving the caret on `line`. */
    const edit = (edits: readonly TextEdit[], line = caretLine) => {
        const { model } = shown;
        const events: editor.IModelContentChangedEvent[] = [];
        const listener = model.onDidChangeContent((e) => events.push(e));
        model.pushEditOperations(
            null,
            edits.map(({ at, end = at, text }) => ({
                range: rangeOfSpan(model, { end, start: at }),
                text,
            })),
            () => null,
        );
        listener.dispose();
        caretLine = line;
        events.forEach(contentChanged.fire);
    };
    const textIn = (range: IRange) => shown.model.getValueInRange(range);
    const marks = () =>
        shown.model
            .getAllDecorations()
            .filter(({ options }) => options.hoverMessage);
    const isOutlined = ({ options }: editor.IModelDecoration) =>
        options.className?.includes('shoreline-dirty-span');

    return {
        editor: ed,
        edit,
        /** The options of each mark. */
        options: () => marks().map(({ options }) => options),
        /** Whose edit each outlined code is, by its text. */
        groups: () =>
            Object.fromEntries(
                marks()
                    .filter(isOutlined)
                    .map(({ options, range }) => [
                        textIn(range),
                        /dirty-span--(\w+)/.exec(options.className ?? '')?.[1],
                    ]),
            ),
        /** What an editor that is done with still holds. */
        leftovers: () => ({
            decorations: shown.model.getAllDecorations().length,
            listeners:
                contentChanged.listeners.size + modelChanged.listeners.size,
            zones: shown.layout.getWhitespacesCount(),
        }),
        moveCaret: (line: number) => {
            caretLine = line;
        },
        /** Shows another text, with nothing on it, as Monaco does. */
        open: (nextSource: string, nextPath: string) => {
            shown.model.dispose();
            shown = documentOf(nextPath, nextSource);
            zones = new Map();
            caretLine = 1;
            scrollTop = 0;
            modelChanged.fire();
        },
        /** How far down the screen `line` is, in lines. */
        rowOf: (line = caretLine) =>
            (shown.layout.getVerticalOffsetForLineNumber(line) - scrollTop) /
            LINE_HEIGHT,
        scrollTo: (row: number) => {
            scrollTop = row * LINE_HEIGHT;
        },
        /**
         * The text as it is drawn: an edit in brackets with its ghost, and a
         * line that is not part of the text after a `~`.
         */
        shown: (): string => {
            const { layout, model } = shown;
            const inserts = marks().flatMap((mark) => {
                const { options, range } = mark;
                const start = model.getOffsetAt(range.getStartPosition());
                const end = model.getOffsetAt(range.getEndPosition());
                const ghost = options.after?.content ?? '';
                return isOutlined(mark)
                    ? [
                          { at: start, text: '[' },
                          { at: end, text: `${ghost}]` },
                      ]
                    : [{ at: end, text: ghost && `{${ghost}}` }];
            });
            const text = inserts
                .toSorted((a, b) => b.at - a.at)
                .reduce(
                    (all, { at, text: insert }) =>
                        all.slice(0, at) + insert + all.slice(at),
                    model.getValue(),
                );
            const lines = text.split('\n');
            for (const zone of layout.getWhitespaces().toReversed()) {
                const code = zones.get(zone.id)?.domNode.textContent;
                lines.splice(zone.afterLineNumber, 0, `~ ${code}`);
            }
            return lines.join('\n');
        },
        text: () => shown.model.getValue(),
        /** Types `text` over the text from `at` to `end`. */
        type: (at: number, text: string, end = at) => {
            const above = shown.model.getValue().slice(0, at) + text;
            edit([{ at, end, text }], above.split('\n').length);
        },
        /** Runs `change`, which edits the model itself, as a control does. */
        write: (change: () => void) => {
            const listener = shown.model.onDidChangeContent(
                contentChanged.fire,
            );
            change();
            listener.dispose();
        },
    };
}
