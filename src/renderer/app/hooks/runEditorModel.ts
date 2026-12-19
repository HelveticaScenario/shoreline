import type { editor } from 'monaco-editor';
import { unformatPath } from '../../components/monaco/monacoHelpers';
import electronAPI from '../../electronAPI';

/** Whether `model` is the editor model of buffer `bufferId`. */
export function modelMatchesBuffer(
    model: editor.ITextModel | null | undefined,
    bufferId: string,
): boolean {
    if (!model) {
        return false;
    }
    const raw = model.uri.fsPath ?? model.uri.path;
    const unformatted = unformatPath(raw).replace(/\\/g, '/');
    const target = bufferId.replace(/\\/g, '/');
    return (
        unformatted === target ||
        unformatted === `/${target}` ||
        `/${unformatted}` === target
    );
}

/** Editor models whose closing Main hears about. */
const reported = new WeakSet<editor.ITextModel>();

/** Tells Main when `model`, which a patch runs from, closes. */
export function reportClosing(model: editor.ITextModel): void {
    if (!reported.has(model)) {
        reported.add(model);
        const uri = model.uri.toString();
        model.onWillDispose(() => {
            void electronAPI.languageServer.patchClosed(uri);
        });
    }
}
