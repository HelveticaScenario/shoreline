import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import type { Monaco } from '../../../../hooks/useCustomMonaco';
import { realTextModel } from '../../../../app/__tests__/textModel';

export type OpenModel = ReturnType<typeof realTextModel>;

interface Opener {
    openCodeEditor(source: unknown, resource: URI): boolean;
}

/** The few parts of the editor the language client drives, over the editor's
 *  own text models. */
export function fakeMonaco() {
    const models = new Map<string, OpenModel>();
    const commands = new Map<string, (...args: unknown[]) => unknown>();
    const openers = new Set<Opener>();
    const messages: { message: string; position: unknown }[] = [];
    const editorOf = (uri: string) => ({
        getContribution: () => ({
            showMessage: (message: string, position: unknown) =>
                messages.push({ message, position }),
        }),
        getModel: () => ({ uri: URI.parse(uri) }),
        getPosition: () => ({ column: 1, lineNumber: 1 }),
    });
    const monaco = {
        Uri: URI,
        editor: {
            getEditors: () => [...models.keys()].map(editorOf),
            getModel: (uri: URI) => models.get(uri.toString())?.model ?? null,
            registerCommand: (
                id: string,
                run: (...args: unknown[]) => unknown,
            ) => {
                commands.set(id, run);
                return { dispose: () => commands.delete(id) };
            },
            registerEditorOpener: (opener: Opener) => {
                openers.add(opener);
                return { dispose: () => openers.delete(opener) };
            },
        },
    } as unknown as Monaco;
    return {
        /** Shows a model holding `text` in an editor of its own. */
        addModel(uri: string, text: string): OpenModel {
            const model = realTextModel(text, uri);
            models.set(uri, model);
            return model;
        },
        commandIds: () => [...commands.keys()],
        messages,
        monaco,
        /** Whether anything but the editor itself opens `uri`. */
        open: (uri: string) =>
            [...openers].some((opener) =>
                opener.openCodeEditor(null, URI.parse(uri)),
            ),
        runCommand: (id: string, ...args: unknown[]) =>
            commands.get(id)!(null, ...args),
    };
}
