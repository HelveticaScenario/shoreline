import type { editor, IPosition } from 'monaco-editor';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { Range } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/core/range';
import { Selection } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/core/selection';
import {
    ContentWidgetPositionPreference,
    EndOfLineSequence,
    TrackedRangeStickiness,
} from '@codingame/monaco-vscode-api/vscode/vs/editor/common/standalone/standaloneEnums';
import { realTextModel } from '../../app/__tests__/textModel';

export type TextModel = ReturnType<typeof realTextModel>;

const START = new Selection(1, 1, 1, 1);

/** The Monaco editor and namespace surface the session hooks use, over real text models. */
export class EditorSurface {
    readonly models = new Map<string, TextModel>();
    /** Every place the editor was asked to bring into view. */
    readonly revealed: IPosition[] = [];
    private readonly container = document.createElement('div');
    /** What the user types in. */
    private readonly input = document.createElement('textarea');
    private active: TextModel | null = null;
    /** Each model's selection, with the decoration that moves it with edits. */
    private readonly selections = new WeakMap<
        TextModel,
        { decoration: string; selection: Selection }
    >();
    private readonly modelChange = new Set<() => void>();
    private readonly modelCreate = new Set<(m: editor.ITextModel) => void>();
    private readonly selectionChange = new Set<() => void>();
    private readonly textChange = new Set<() => void>();
    private activeContent: { dispose: () => void } | null = null;

    constructor() {
        this.container.append(this.input);
        document.body.append(this.container);
    }

    readonly editor = {
        addCommand: () => null,
        addContentWidget: () => {},
        createContextKey: () => ({ get: () => false, reset() {}, set() {} }),
        createDecorationsCollection: () => ({ clear() {}, set() {} }),
        focus: () => this.input.focus(),
        getContainerDomNode: () => this.container,
        getModel: () => this.active?.model ?? null,
        getPosition: () => this.selection?.getPosition() ?? null,
        getSelection: () => this.selection,
        getSelections: () => [],
        layoutContentWidget: () => {},
        onDidChangeCursorSelection: (cb: () => void) => {
            this.selectionChange.add(cb);
            return { dispose: () => this.selectionChange.delete(cb) };
        },
        onDidChangeModel: (cb: () => void) => {
            this.modelChange.add(cb);
            return { dispose: () => this.modelChange.delete(cb) };
        },
        removeContentWidget: () => {},
        revealPositionInCenterIfOutsideViewport: (position: IPosition) =>
            this.revealed.push(position),
        setPosition: (position: IPosition) =>
            this.select(Selection.fromPositions(position)),
        setSelection: (range: Range) =>
            this.select(Selection.fromRange(range, 0)),
        trigger: () => {},
    } as unknown as editor.IStandaloneCodeEditor;

    readonly monaco = {
        editor: {
            ContentWidgetPositionPreference,
            EndOfLineSequence,
            getModel: (uri: URI) =>
                this.models.get(uri.toString())?.model ?? null,
            getModels: () => [...this.models.values()].map((m) => m.model),
            onDidCreateModel: (cb: (m: editor.ITextModel) => void) => {
                this.modelCreate.add(cb);
                return { dispose: () => this.modelCreate.delete(cb) };
            },
            TrackedRangeStickiness,
        },
        KeyCode: { KeyY: 55, KeyZ: 56 },
        KeyMod: { CtrlCmd: 2048, Shift: 1024 },
        Range,
        Uri: URI,
    } as never;

    /** The selection in the model shown. */
    get selection(): Selection | null {
        const shown = this.active && this.selections.get(this.active);
        return shown?.selection ?? null;
    }

    get isFocused(): boolean {
        return this.container.contains(document.activeElement);
    }

    /** Select `next`, which listeners hear of only when it is a change. */
    private select(next: Selection): void {
        const shown = this.active;
        if (!shown) {
            return;
        }
        const previous = this.selections.get(shown);
        const [decoration] = shown.model.deltaDecorations(
            previous ? [previous.decoration] : [],
            [{ options: {}, range: next }],
        );
        this.selections.set(shown, { decoration, selection: next });
        if (!next.equalsSelection(previous?.selection ?? START)) {
            for (const cb of [...this.selectionChange]) {
                cb();
            }
        }
    }

    /** Take the selection along with an edit to the text around it. */
    private readonly followEdit = (): void => {
        const { decoration, selection } = this.selections.get(this.active!)!;
        const range = this.active!.model.getDecorationRange(decoration)!;
        this.select(
            selection.isEmpty()
                ? Selection.fromPositions(Range.getEndPosition(range))
                : Selection.fromRange(range, selection.getDirection()),
        );
    };

    /** Show the model at `uri`, creating it with `content` as the editor does for a new tab. */
    show(uri: string | null, content: string): void {
        let next: TextModel | null = null;
        if (uri !== null) {
            const key = URI.parse(uri).toString();
            next = this.models.get(key) ?? null;
            if (!next) {
                next = realTextModel(content, uri);
                this.models.set(key, next);
                for (const cb of [...this.modelCreate]) {
                    cb(next.model);
                }
            }
        }
        if (next !== this.active) {
            this.active = next;
            if (!this.selection) {
                this.select(START);
            }
            this.activeContent?.dispose();
            this.activeContent =
                next?.model.onDidChangeContent(() => {
                    this.followEdit();
                    this.notifyText();
                }) ?? null;
            for (const cb of [...this.modelChange]) {
                cb();
            }
            this.notifyText();
        }
    }

    /** Follow the shown text, as `useSyncExternalStore` subscribes. */
    subscribeText = (cb: () => void): (() => void) => {
        this.textChange.add(cb);
        return () => {
            this.textChange.delete(cb);
        };
    };

    shownText = (): string => this.active?.text() ?? '';

    private notifyText(): void {
        for (const cb of [...this.textChange]) {
            cb();
        }
    }

    /** Dispose the models of tabs no longer open, as the editor does. */
    keepOnly(uris: ReadonlySet<string>): void {
        for (const [key, m] of this.models) {
            if (!uris.has(key)) {
                this.models.delete(key);
                m.model.dispose();
            }
        }
    }

    get shown(): TextModel | null {
        return this.active;
    }

    dispose(): void {
        this.container.remove();
    }
}
