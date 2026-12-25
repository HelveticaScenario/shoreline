import type { IPosition, editor } from 'monaco-editor';
import { describe, expect, test } from 'vitest';
import { realTextModel } from '../../app/__tests__/textModel';
import {
    WORKSPACE_PATH_MIME,
    installWorkspacePathDrop,
} from './workspacePathDrop';

const KICK = '/wavs/kick.wav';

/** A drag from the explorer, or of plain text when `types` says so. */
const dragging = (path: string, types = [WORKSPACE_PATH_MIME]) => {
    const drag = {
        clientX: 0,
        clientY: 0,
        dataTransfer: { dropEffect: 'none', getData: () => path, types },
        prevented: false,
        preventDefault: () => {
            drag.prevented = true;
        },
        stopPropagation: () => {},
    };
    return drag;
};

/** An editor showing `source`, whose patches prefer the quote `quote`. */
function editorOn(source: string, quote = "'") {
    const song = realTextModel(source);
    const listeners: Record<string, (e: DragEvent) => void> = {};
    let target = 0;
    let caret: number | null = null;
    const stand = {
        executeEdits: (
            _: string,
            edits: editor.IIdentifiedSingleEditOperation[],
        ) => song.model.pushEditOperations(null, edits, () => null),
        focus: () => {},
        getContainerDomNode: () => ({
            addEventListener: (type: string, fn: (e: DragEvent) => void) => {
                listeners[type] = fn;
            },
        }),
        getModel: () => song.model,
        getTargetAtClientPoint: () => ({
            position: song.model.getPositionAt(target),
        }),
        setPosition: (position: IPosition) => {
            caret = song.model.getOffsetAt(position);
        },
    };
    installWorkspacePathDrop(stand as never, () => quote);
    return {
        caret: () => caret,
        /** The patch after `drag` drops at `offset`. */
        drop: (offset: number, drag = dragging(KICK)) => {
            target = offset;
            listeners.drop(drag as unknown as DragEvent);
            return song.text();
        },
        dragOver: (drag: ReturnType<typeof dragging>) =>
            listeners.dragover(drag as unknown as DragEvent),
    };
}

/** The patch `source` after a path drops at `offset`. */
const dropAt = (source: string, offset: number, quote?: string) =>
    editorOn(source, quote).drop(offset);

describe('a workspace path dropped', () => {
    test.each([
        ['a comment', '// it'],
        ['a block comment', "/* it's\nhere */"],
        ['a regex', "const r = /'/"],
        ['a template of several lines', 'const t = `it\n`'],
    ])('onto a string after %s replaces the string', (_, before) => {
        const source = `${before}\n$sampler('/old.wav')`;
        expect(dropAt(source, source.indexOf('old'))).toBe(
            `${before}\n$sampler('/wavs/kick.wav')`,
        );
    });

    test('onto a string inside a template replaces that string', () => {
        const source = "f(`${g('/old.wav')}`)";
        expect(dropAt(source, source.indexOf('old'))).toBe(
            "f(`${g('/wavs/kick.wav')}`)",
        );
    });

    test.each([
        ['a comment', '// it', 4],
        ['a string that does not end', "$sampler('/old", 12],
    ])('into %s inserts the path in quotes', (_, source, at) => {
        expect(dropAt(source, at)).toBe(
            `${source.slice(0, at)}'/wavs/kick.wav'${source.slice(at)}`,
        );
    });

    test('onto a string replaces it and leaves the caret after it', () => {
        const drop = editorOn("$sampler('/wavs/old.wav', 5)");
        expect(drop.drop(13)).toBe("$sampler('/wavs/kick.wav', 5)");
        expect(drop.caret()).toBe(25);
    });

    test('between arguments inserts the path and leaves the caret after it', () => {
        const drop = editorOn('$sampler(, 5)');
        expect(drop.drop(9)).toBe("$sampler('/wavs/kick.wav', 5)");
        expect(drop.caret()).toBe(25);
    });

    test.each([
        ['"', '$sampler("/wavs/kick.wav", 5)'],
        ['`', '$sampler(`/wavs/kick.wav`, 5)'],
    ])('is written in the preferred quote %s', (quote, expected) => {
        expect(dropAt("$sampler('/old.wav', 5)", 12, quote)).toBe(expected);
    });

    test('from elsewhere than the explorer changes nothing', () => {
        const drop = editorOn("$sampler('/old.wav')");
        expect(drop.drop(12, dragging(KICK, ['text/plain']))).toBe(
            "$sampler('/old.wav')",
        );
    });
});

describe('a drag over the editor', () => {
    test('from the explorer is taken as a copy', () => {
        const drag = dragging(KICK);
        editorOn('').dragOver(drag);
        expect(drag.prevented).toBe(true);
        expect(drag.dataTransfer.dropEffect).toBe('copy');
    });

    test('of plain text is left to the editor', () => {
        const drag = dragging('kick', ['text/plain']);
        editorOn('').dragOver(drag);
        expect(drag.prevented).toBe(false);
        expect(drag.dataTransfer.dropEffect).toBe('none');
    });
});
