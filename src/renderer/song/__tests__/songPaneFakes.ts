import { vi } from 'vitest';

/**
 * The fakes a song pane test stands in for the app with, built in its
 * `vi.hoisted`: the Electron API, a Monaco that records the editors it
 * makes, and the models those show.
 */
export function songPaneFakes() {
    const fakes = (() => {
        type Listener = () => void;
        const listeners = () => {
            const set = new Set<Listener>();
            return {
                fire: () => set.forEach((l) => l()),
                on: (l: Listener) => {
                    set.add(l);
                    return { dispose: () => set.delete(l) };
                },
            };
        };
        const editors: {
            focus: ReturnType<typeof listeners>;
            blur: ReturnType<typeof listeners>;
            setPosition: ReturnType<typeof vi.fn>;
            focusEditor: ReturnType<typeof vi.fn>;
            dispose: ReturnType<typeof vi.fn>;
            model: unknown;
            position: { column: number; lineNumber: number } | null;
        }[] = [];
        const models = new Map<string, { dispose(): void }>();
        const fileChanges = new Set<
            (change: { filePath: string; content: string }) => void
        >();
        const monaco = {
            editor: {
                create: (_host: HTMLElement, options: { model: unknown }) => {
                    const made = {
                        blur: listeners(),
                        dispose: vi.fn(),
                        focus: listeners(),
                        focusEditor: vi.fn(),
                        model: options.model,
                        position: null as {
                            column: number;
                            lineNumber: number;
                        } | null,
                        setPosition: vi.fn(),
                    };
                    editors.push(made);
                    return {
                        dispose: made.dispose,
                        focus: made.focusEditor,
                        getPosition: () => made.position,
                        getValue: () =>
                            (made.model as { getValue(): string }).getValue(),
                        onDidBlurEditorText: made.blur.on,
                        onDidFocusEditorText: made.focus.on,
                        revealLineInCenter: () => {},
                        setPosition: made.setPosition,
                        updateOptions: () => {},
                    };
                },
                createModel: (text: string, _language: string, uri: string) => {
                    const model = fakes.makeModel(text, uri);
                    models.set(uri, model);
                    return model;
                },
                getModel: (uri: string) => models.get(uri) ?? null,
            },
            Uri: { parse: (uri: string) => uri },
        };
        return {
            api: {
                filesystem: {
                    onFileChanged: (
                        listener: (change: {
                            filePath: string;
                            content: string;
                        }) => void,
                    ) => {
                        fileChanges.add(listener);
                        return () => fileChanges.delete(listener);
                    },
                    readFile: vi.fn(),
                    writeFile: vi.fn(),
                },
                song: {
                    onState: vi.fn((listener: (state: unknown) => void) => {
                        fakes.publish = listener;
                        return () => {};
                    }),
                    hold: vi.fn(async (): Promise<unknown> => null),
                    preview: vi.fn(),
                    resume: vi.fn(async (): Promise<unknown> => null),
                    seek: vi.fn(),
                    show: vi.fn(async () => {}),
                    start: vi.fn(),
                    state: vi.fn(),
                    step: vi.fn(),
                    stop: vi.fn(),
                },
            },
            editors,
            fileChanges,
            publish: (_state: unknown) => {},
            makeModel: null as unknown as (
                text: string,
                uri: string,
            ) => {
                dispose(): void;
            },
            models,
            monaco,
        };
    })();
    return fakes;
}

/** The song line marks each pane made, which a test mocks `SongLineMarks` with. */
export function songLineMarksFake() {
    const made: {
        editor: unknown;
        preview: (cue: unknown) => void;
        shown: unknown[];
        disposed: boolean;
    }[] = [];
    class SongLineMarks {
        private readonly made: (typeof made)[number];
        constructor(
            _monaco: unknown,
            editor: unknown,
            preview: (cue: unknown) => void,
        ) {
            this.made = { disposed: false, editor, preview, shown: [] };
            made.push(this.made);
        }
        show(state: unknown) {
            this.made.shown.push(state);
        }
        dispose() {
            this.made.disposed = true;
        }
    }
    return { made, SongLineMarks };
}

/** Whether the pane is in a session, and the flush of its edits on their way. */
export const sessionFake = () => ({
    flush: vi.fn(async () => true),
    inSession: false,
});
