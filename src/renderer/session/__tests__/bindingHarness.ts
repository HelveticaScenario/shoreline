import { vi } from 'vitest';
import * as Y from 'yjs';
import { realTextModel } from '../../app/__tests__/textModel';
import { YjsModelBinding, type YjsModelBindingHost } from '../yjsModelBinding';
import type { BindableTextModel, LocalContentChange } from '../yjsModelOps';

/** Minimal LF/CRLF-aware fake Monaco `ITextModel` for deterministic unit tests. */
export class FakeTextModel implements BindableTextModel {
    private text: string;
    private eol: '\n' | '\r\n';

    constructor(initial: string, eol: '\n' | '\r\n' = '\n') {
        this.text = initial;
        this.eol = eol;
    }

    isDisposed(): boolean {
        return false;
    }

    getEOL(): string {
        return this.eol;
    }

    setEOL(eol: number): void {
        this.eol = eol === 0 ? '\n' : '\r\n';
        this.text =
            this.eol === '\n'
                ? this.text.replace(/\r\n/g, '\n')
                : this.text.replace(/\r?\n/g, '\r\n');
    }

    getValue(): string {
        return this.text;
    }

    /** This model does not count versions. */
    getVersionId(): number {
        return 1;
    }

    /** This model holds no decorations. */
    getDecorationRange(): null {
        return null;
    }

    deltaDecorations(_oldIds: string[], added: unknown[]): string[] {
        return added.map(() => '');
    }

    getFullModelRange() {
        const end = this.getPositionAt(this.text.length);
        return {
            endColumn: end.column,
            endLineNumber: end.lineNumber,
            startColumn: 1,
            startLineNumber: 1,
        };
    }

    getPositionAt(offset: number): { lineNumber: number; column: number } {
        const clamped = Math.max(0, Math.min(offset, this.text.length));
        let lineNumber = 1;
        let lastNl = -1;
        for (let i = 0; i < clamped; i++) {
            if (this.text[i] === '\n') {
                lineNumber++;
                lastNl = i;
            }
        }
        return { column: clamped - lastNl, lineNumber };
    }

    getOffsetAt(pos: { lineNumber: number; column: number }): number {
        let line = 1;
        let idx = 0;
        while (line < pos.lineNumber && idx < this.text.length) {
            if (this.text[idx] === '\n') {
                line++;
            }
            idx++;
        }
        return Math.min(this.text.length, idx + pos.column - 1);
    }

    applyEdits(
        operations: Array<{
            range: {
                startLineNumber: number;
                startColumn: number;
                endLineNumber: number;
                endColumn: number;
            };
            text: string | null;
        }>,
    ): void {
        const indexed = operations
            .map((op) => ({
                end: this.getOffsetAt({
                    column: op.range.endColumn,
                    lineNumber: op.range.endLineNumber,
                }),
                start: this.getOffsetAt({
                    column: op.range.startColumn,
                    lineNumber: op.range.startLineNumber,
                }),
                text: op.text ?? '',
            }))
            .sort((a, b) => b.start - a.start);
        for (const op of indexed) {
            this.text =
                this.text.slice(0, op.start) +
                op.text +
                this.text.slice(op.end);
        }
    }

    /** A local edit, and the content change Monaco reports for it. */
    userEdit(
        rangeOffset: number,
        rangeLength: number,
        text: string,
    ): LocalContentChange {
        this.text =
            this.text.slice(0, rangeOffset) +
            text +
            this.text.slice(rangeOffset + rangeLength);
        return { rangeLength, rangeOffset, text };
    }
}

/** A binding over `models` (buffer id → model), solo unless `host` says otherwise. */
export function bindingOver(
    models: Readonly<Record<string, BindableTextModel>>,
    host: Partial<YjsModelBindingHost> = {},
): YjsModelBinding {
    return new YjsModelBinding({
        closeFile: vi.fn(),
        eolLf: 0,
        getDocState: async () => null,
        getModel: (id) => models[id] ?? null,
        isActiveModel: (model) => Object.values(models).includes(model),
        isConnected: () => false,
        isSessionDoc: () => true,
        onApplyingRemoteChange: vi.fn(),
        onDocChanged: vi.fn(),
        onModelSynced: vi.fn(),
        onRemoteContent: vi.fn(),
        openFile: vi.fn(),
        sendUpdate: vi.fn(),
        ...host,
    });
}

export async function flushMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
}

/** `main.sl` holding `initial`, bound to a session whose host's doc takes its updates. */
export async function inSession(
    initial: string,
    host: Partial<YjsModelBindingHost> = {},
) {
    const hostDoc = new Y.Doc();
    hostDoc.getText('content').insert(0, initial);
    const state = Y.encodeStateAsUpdate(hostDoc);
    const { model, type } = realTextModel(initial);
    const sent: Uint8Array[] = [];
    const binding = bindingOver(
        { 'main.sl': model },
        {
            getDocState: async () => state,
            isConnected: () => true,
            sendUpdate: (_id, update) => {
                sent.push(update);
                Y.applyUpdate(hostDoc, update);
            },
            ...host,
        },
    );
    binding.attachModel('main.sl', model);
    model.onDidChangeContent(({ changes }) =>
        binding.applyLocalChanges('main.sl', changes),
    );
    await flushMicrotasks();
    return {
        binding,
        hostText: () => hostDoc.getText('content').toJSON(),
        model,
        /** A peer's edit, reaching the host's doc and this binding. */
        peerEdit: (edit: (text: Y.Text) => void) => {
            const before = Y.encodeStateVector(hostDoc);
            edit(hostDoc.getText('content'));
            binding.applyRemoteUpdate(
                'main.sl',
                Y.encodeStateAsUpdate(hostDoc, before),
            );
        },
        /** Preview `text` in place of `was`, as `owner`'s control does. */
        preview: (was: string, text: string, owner?: string) => {
            const start = model.getValue().indexOf(was);
            return binding.applyCodePreviewEdits(
                'main.sl',
                [{ end: start + was.length, start, text }],
                { owner },
            );
        },
        sent,
        /** The user types `text` over `length` characters at `at`. */
        type: (at: number, text: string, length = 0) =>
            type(at, text, at + length),
    };
}
