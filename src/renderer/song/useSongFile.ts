import { useEffect, useState } from 'react';
import type { editor } from 'monaco-editor';
import { formatPath } from '../components/monaco/monacoHelpers';
import electronAPI from '../electronAPI';
import type { Monaco } from '../hooks/useCustomMonaco';
import { getErrorMessage } from '../utils/errorUtils';
import { fileName } from '../utils/fileName';
import { SONG_LANGUAGE } from './songLanguage';
import { SONG_TEMPLATE } from './songTemplate';

export interface SongFile {
    /** The script's model, once read; null while reading or after an error. */
    model: editor.ITextModel | null;
    /** The script differs from the file on disk. */
    dirty: boolean;
    /** Why the script could not be read or saved. */
    error: string | null;
    save: () => Promise<void>;
}

/**
 * The text of song script `songPath`, read from it or, when it doesn't
 * exist, written to it from the template.
 */
async function readOrCreate(songPath: string): Promise<string> {
    try {
        return await electronAPI.filesystem.readFile(songPath);
    } catch {
        // Written only over an empty or missing file, never over a script.
        const written = await electronAPI.filesystem.writeFile(
            songPath,
            SONG_TEMPLATE,
            '',
        );
        if (written.success) {
            return SONG_TEMPLATE;
        }
        return electronAPI.filesystem.readFile(songPath);
    }
}

interface Loaded {
    songPath: string;
    model: editor.ITextModel;
    saved: string;
}

/**
 * The song script of the open pane: its model, whether it is saved, and
 * saving it. The model has the file's URI, which the patch editor's session
 * sync binds while the pane is open, so peers co-edit it as any file. A
 * change on disk replaces a saved script; over unsaved edits it is noted,
 * and saving writes the edits over it.
 */
export function useSongFile(monaco: Monaco | null, songPath: string): SongFile {
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [dirty, setDirty] = useState(false);
    const [error, setError] = useState<{ songPath: string; message: string }>();

    useEffect(() => {
        if (!monaco) {
            return;
        }
        let live = true;
        /** A model this pane made, which it disposes; another's stays. */
        let created: editor.ITextModel | null = null;
        readOrCreate(songPath).then(
            (text) => {
                if (!live) {
                    return;
                }
                const uri = monaco.Uri.parse(formatPath(songPath));
                const model =
                    monaco.editor.getModel(uri) ??
                    (created = monaco.editor.createModel(
                        text,
                        SONG_LANGUAGE,
                        uri,
                    ));
                setLoaded({ model, saved: text, songPath });
                setDirty(model.getValue() !== text);
            },
            (err: unknown) => {
                if (live) {
                    setError({
                        message: getErrorMessage(
                            err,
                            `Couldn't open ${songPath}`,
                        ),
                        songPath,
                    });
                }
            },
        );
        return () => {
            live = false;
            setLoaded(null);
            created?.dispose();
        };
    }, [monaco, songPath]);

    const current = loaded?.songPath === songPath ? loaded : null;
    useEffect(() => {
        if (!current) {
            return;
        }
        const { model, saved } = current;
        const listener = model.onDidChangeContent(() =>
            setDirty(model.getValue() !== saved),
        );
        return () => listener.dispose();
    }, [current]);
    useEffect(() => {
        if (!current) {
            return;
        }
        return electronAPI.filesystem.onFileChanged(({ content, filePath }) => {
            const { model, saved } = current;
            if (filePath !== songPath || content === saved) {
                return;
            }
            if (model.getValue() === saved) {
                model.pushEditOperations(
                    null,
                    [{ range: model.getFullModelRange(), text: content }],
                    () => null,
                );
                setError(undefined);
            } else {
                setError({
                    message: `${fileName(songPath)} changed on disk; saving writes your edits over it`,
                    songPath,
                });
            }
            setLoaded({ ...current, saved: content });
            setDirty(model.getValue() !== content);
        });
    }, [current, songPath]);

    const save = async () => {
        if (!current) {
            return;
        }
        const text = current.model.getValue();
        const result = await electronAPI.filesystem.writeFile(
            songPath,
            text,
            current.saved,
        );
        if (result.success) {
            setLoaded({ ...current, saved: text });
            setDirty(current.model.getValue() !== text);
            setError(undefined);
        } else {
            setError({
                message:
                    'conflict' in result
                        ? `${songPath} changed on disk; it was not saved`
                        : (result.error ?? `Couldn't save ${songPath}`),
                songPath,
            });
        }
    };

    return {
        dirty,
        error: error?.songPath === songPath ? error.message : null,
        model: current?.model ?? null,
        save,
    };
}
