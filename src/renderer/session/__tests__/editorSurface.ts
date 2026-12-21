import type { editor } from 'monaco-editor';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { realTextModel } from '../../app/__tests__/textModel';

export type TextModel = ReturnType<typeof realTextModel>;

function disposable() {
    return { dispose: () => {} };
}

/** The Monaco editor and namespace surface the session hooks use, over real text models. */
export class EditorSurface {
    readonly models = new Map<string, TextModel>();
    private active: TextModel | null = null;
    private readonly modelChange = new Set<() => void>();
    private readonly modelCreate = new Set<(m: editor.ITextModel) => void>();
    private readonly textChange = new Set<() => void>();
    private activeContent: { dispose: () => void } | null = null;

    readonly editor = {
        addCommand: () => null,
        addContentWidget: () => {},
        createContextKey: () => ({ get: () => false, reset() {}, set() {} }),
        createDecorationsCollection: () => ({ clear() {}, set() {} }),
        focus: () => {},
        getModel: () => this.active?.model ?? null,
        getPosition: () => null,
        getSelection: () => null,
        getSelections: () => [],
        layoutContentWidget: () => {},
        onDidChangeCursorSelection: () => disposable(),
        onDidChangeModel: (cb: () => void) => {
            this.modelChange.add(cb);
            return { dispose: () => this.modelChange.delete(cb) };
        },
        removeContentWidget: () => {},
        revealPositionInCenterIfOutsideViewport: () => {},
        setPosition: () => {},
        trigger: () => {},
    } as unknown as editor.IStandaloneCodeEditor;

    readonly monaco = {
        editor: {
            EndOfLineSequence: { CRLF: 1, LF: 0 },
            getModel: (uri: URI) =>
                this.models.get(uri.toString())?.model ?? null,
            getModels: () => [...this.models.values()].map((m) => m.model),
            onDidCreateModel: (cb: (m: editor.ITextModel) => void) => {
                this.modelCreate.add(cb);
                return { dispose: () => this.modelCreate.delete(cb) };
            },
        },
        KeyCode: { KeyY: 55, KeyZ: 56 },
        KeyMod: { CtrlCmd: 2048, Shift: 1024 },
        Uri: URI,
    } as never;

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
            this.activeContent?.dispose();
            this.activeContent =
                next?.model.onDidChangeContent(() => this.notifyText()) ?? null;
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
}

/** The Monaco model URI of the buffer at `absPath`, as `formatPath` builds it. */
export function fileUri(absPath: string): string {
    const p = absPath.startsWith('/') ? absPath : `/${absPath}`;
    return `file://${p}${p.endsWith('.json') ? '' : '.mts'}`;
}
