// @vitest-environment jsdom

/**
 * Following a peer, or jumping to one, against a stand-in editor: what moves
 * the view, what ends it, and what the others hear of this user's caret.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { updateCursor } = vi.hoisted(() => ({ updateCursor: vi.fn() }));
vi.mock('../../electronAPI', () => ({
    default: { session: { updateCursor } },
}));

import type { SessionSnapshot } from '../../../shared/sessionTypes';
import { formatPath } from '../../components/monaco/monacoHelpers';
import { CursorBroadcast } from '../cursorBroadcast';
import {
    followPeer,
    getFollowedPeerId,
    getPeerTarget,
    jumpToPeer,
    releasePeer,
} from '../peerFollow';
import { attachPeerFollow } from '../peerFollowView';
import {
    getSessionBridgeState,
    setSessionApplyingRemote,
    setSessionSnapshot,
    updateSessionPeerCursor,
} from '../sessionBridge';
import {
    notifySessionDocChanged,
    setSessionEditorBinding,
    type SessionEditorBinding,
} from '../sessionEditorBinding';
import { flushMicrotasks } from './bindingHarness';
import { EditorSurface } from './editorSurface';

/** The tabs everyone in the session has open. */
let shared: string[];

const connect = (...ids: string[]) =>
    setSessionSnapshot({
        ...getSessionBridgeState().snapshot,
        openEditors: shared,
        peers: ['me', ...ids].map((id) => ({
            color: '#ffffff',
            id,
            name: id,
            role: 'guest',
        })),
        role: 'host',
        selfId: 'me',
        status: 'connected',
        workspaceRoot: '/ws',
    } as SessionSnapshot);

const disconnect = () =>
    setSessionSnapshot({
        ...getSessionBridgeState().snapshot,
        peers: [],
        role: null,
        status: 'disconnected',
    });

const cursorAt = (
    peerId: string,
    column: number,
    filePath = 'a.sl',
    relPos?: number[],
) =>
    updateSessionPeerCursor(peerId, {
        column,
        filePath,
        lineNumber: 1,
        relPos,
    });

/** Bind the editor to a shared text where every peer's caret is at `offset()`. */
const bindText = (offset: () => number | null) =>
    setSessionEditorBinding({
        encodeRelPos: (_: string, at: number) => [at],
        resolveRelPos: offset,
    } as unknown as SessionEditorBinding);

let surface: EditorSurface;
let detach: () => void;
const showFile =
    vi.fn<(path: string, isWanted: () => boolean) => Promise<void>>();
const onJumpFailed = vi.fn();

const attach = () => {
    detach = attachPeerFollow(surface.editor, { onJumpFailed, showFile });
};

/** Show `absPath`, whose text is one long line. */
const show = (absPath: string) =>
    surface.show(formatPath(absPath), '.'.repeat(80));

/** Show `file` and attach again, as the app does for each buffer it shows. */
const showBuffer = (file: string) => {
    detach();
    show(`/ws/${file}`);
    attach();
};

const caret = () => surface.selection!.positionColumn;
const moveCaret = (column: number) =>
    surface.editor.setPosition({ column, lineNumber: 1 });
/** The columns brought into view, in order. */
const revealed = () => surface.revealed.map(({ column }) => column);

beforeEach(() => {
    showFile.mockReset().mockResolvedValue();
    onJumpFailed.mockReset();
    updateCursor.mockReset();
    shared = ['a.sl', 'b.sl', 'c.sl'];
    surface = new EditorSurface();
    connect('ana', 'ben');
    show('/ws/a.sl');
    attach();
});

afterEach(() => {
    detach();
    surface.dispose();
    releasePeer();
    setSessionEditorBinding(null);
    disconnect();
    vi.useRealTimers();
});

describe('jumping to a peer', () => {
    it('takes the caret to their cursor once', () => {
        cursorAt('ana', 12);
        jumpToPeer('ana');
        expect(caret()).toBe(12);
        expect(revealed()).toEqual([12]);
        expect(surface.isFocused).toBe(true);
        expect(getPeerTarget()).toBeNull();
        cursorAt('ana', 20);
        expect(caret()).toBe(12);

        // Again, with the focus in the editor already.
        jumpToPeer('ana');
        expect(caret()).toBe(20);
        expect(getPeerTarget()).toBeNull();
    });

    it('is dropped while they have no cursor', () => {
        jumpToPeer('ana');
        expect(getPeerTarget()).toBeNull();
    });

    it('finds a cursor this window heard of before the session', () => {
        disconnect();
        cursorAt('ana', 12);
        connect('ana');
        jumpToPeer('ana');
        expect(caret()).toBe(12);
    });

    it('waits for their file, and for its shared text to load', () => {
        let offset: number | null = null;
        bindText(() => offset);
        cursorAt('ana', 1, 'b.sl', [1]);
        jumpToPeer('ana');
        expect(showFile).toHaveBeenCalledWith('b.sl', expect.any(Function));
        showBuffer('b.sl');
        expect(revealed()).toEqual([]);
        offset = 30;
        notifySessionDocChanged();
        expect(caret()).toBe(31);
    });

    it('is dropped, and says so, when their file does not open', async () => {
        showFile.mockRejectedValue(new Error('gone'));
        cursorAt('ana', 3, 'b.sl');
        jumpToPeer('ana');
        await flushMicrotasks();
        expect(onJumpFailed).toHaveBeenCalledWith('b.sl');
        expect(getPeerTarget()).toBeNull();
    });

    it.each([
        ['a second jump', jumpToPeer],
        ['a follow', followPeer],
    ])('and then %s, while their file loads, still shows it', (_, again) => {
        cursorAt('ana', 3, 'b.sl');
        jumpToPeer('ana');
        again('ana');
        expect(showFile).toHaveBeenCalledOnce();
        expect(showFile.mock.calls[0][1]()).toBe(true);
    });

    it('leaves a jump to someone else alone when its file fails to load', async () => {
        const load = Promise.withResolvers<void>();
        showFile.mockReturnValueOnce(load.promise);
        cursorAt('ana', 3, 'b.sl');
        cursorAt('ben', 3, 'c.sl');
        jumpToPeer('ana');
        jumpToPeer('ben');
        load.reject(new Error('gone'));
        await flushMicrotasks();
        expect(getPeerTarget()?.peerId).toBe('ben');
        expect(onJumpFailed).not.toHaveBeenCalled();
    });
});

describe('a file that is no tab of the session', () => {
    beforeEach(() => {
        shared = ['a.sl'];
        connect('ana', 'ben');
        cursorAt('ana', 5, 'b.sl');
    });

    it('is not opened by a jump, which says so', () => {
        jumpToPeer('ana');
        expect(showFile).not.toHaveBeenCalled();
        expect(onJumpFailed).toHaveBeenCalledWith('b.sl');
        expect(getPeerTarget()).toBeNull();
    });

    it('is opened by a follow once it is shared', () => {
        followPeer('ana');
        expect(showFile).not.toHaveBeenCalled();
        shared = ['a.sl', 'b.sl'];
        connect('ana', 'ben');
        expect(showFile).toHaveBeenCalledOnce();
        const [, isWanted] = showFile.mock.calls[0];
        expect(isWanted()).toBe(true);
        shared = ['a.sl'];
        connect('ana', 'ben');
        expect(isWanted()).toBe(false);
    });
});

describe('following a peer', () => {
    it('keeps their cursor in view and leaves the caret alone', () => {
        cursorAt('ana', 12);
        followPeer('ana');
        cursorAt('ana', 40);
        expect(revealed()).toEqual([12, 40]);
        expect(caret()).toBe(1);
        expect(surface.isFocused).toBe(false);
    });

    it('stays put until their cursor moves', () => {
        cursorAt('ana', 12);
        followPeer('ana');
        cursorAt('ben', 50);
        notifySessionDocChanged();
        expect(revealed()).toEqual([12]);
    });

    it('shows it again to whoever follows again', () => {
        cursorAt('ana', 12);
        followPeer('ana');
        releasePeer();
        followPeer('ana');
        expect(revealed()).toEqual([12, 12]);
    });

    it("moves with their typing, not with another's edits above them", () => {
        let offset = 10;
        bindText(() => offset);
        cursorAt('ana', 1, 'a.sl', [1]);
        followPeer('ana');
        offset = 20;
        notifySessionDocChanged();
        expect(revealed()).toEqual([11]);
        // A caret keeps its anchor as its owner types in front of it.
        cursorAt('ana', 1, 'a.sl', [1]);
        expect(revealed()).toEqual([11, 21]);
    });

    it('goes with them to another file, only while that is where they are', () => {
        cursorAt('ana', 12);
        followPeer('ana');
        cursorAt('ana', 5, 'b.sl');
        const [, isWanted] = showFile.mock.calls[0];
        expect(isWanted()).toBe(true);
        showBuffer('b.sl');
        expect(revealed()).toEqual([12, 5]);
        expect(getFollowedPeerId()).toBe('ana');
        cursorAt('ana', 5, 'c.sl');
        expect(isWanted()).toBe(false);
    });

    it('asks once for a file that is loading, and again if it fails', async () => {
        const load = Promise.withResolvers<void>();
        showFile.mockReturnValueOnce(load.promise);
        followPeer('ana');
        for (const column of [5, 6, 7]) {
            cursorAt('ana', column, 'b.sl');
        }
        expect(showFile).toHaveBeenCalledOnce();
        load.reject(new Error('gone'));
        await flushMicrotasks();
        expect(getFollowedPeerId()).toBe('ana');
        cursorAt('ana', 8, 'b.sl');
        expect(showFile).toHaveBeenCalledTimes(2);
        expect(onJumpFailed).not.toHaveBeenCalled();
    });

    it('waits while they have no cursor', () => {
        followPeer('ana');
        updateSessionPeerCursor('ana', null);
        expect(getFollowedPeerId()).toBe('ana');
        cursorAt('ana', 7);
        expect(revealed()).toEqual([7]);
    });

    it.each([
        ['the text', () => surface.editor.focus()],
        [
            'a panel in it',
            () => {
                const panel = document.createElement('button');
                surface.editor.getContainerDomNode().append(panel);
                panel.focus();
            },
        ],
    ])('ends as the user gives %s the focus', (_, focus) => {
        followPeer('ana');
        focus();
        expect(getFollowedPeerId()).toBeNull();
    });

    it('goes on as the caret moves without the user in the editor', () => {
        followPeer('ana');
        moveCaret(9);
        showBuffer('b.sl');
        expect(getFollowedPeerId()).toBe('ana');
    });

    it('ends when they leave', () => {
        followPeer('ana');
        connect('ben');
        expect(getFollowedPeerId()).toBeNull();
    });

    it('turns to whoever is followed next', () => {
        cursorAt('ana', 12);
        cursorAt('ben', 30);
        followPeer('ben');
        followPeer('ana');
        expect(revealed()).toEqual([30, 12]);
        cursorAt('ben', 40);
        expect(revealed()).toEqual([30, 12]);
    });
});

describe("telling the others about this user's caret", () => {
    let own: CursorBroadcast;
    const lastSent = () => updateCursor.mock.lastCall?.[0];
    const sentColumns = () =>
        updateCursor.mock.calls.map(([cursor]) => cursor?.column);

    beforeEach(() => {
        vi.useFakeTimers();
        own = new CursorBroadcast(surface.editor);
    });
    afterEach(() => own.dispose());

    it('leaves it where it was while a follow moves through files', () => {
        moveCaret(4);
        cursorAt('ana', 5, 'b.sl');
        followPeer('ana');
        showBuffer('b.sl');
        vi.runAllTimers();
        expect(lastSent()).toMatchObject({ column: 4, filePath: 'a.sl' });
        releasePeer();
        vi.runAllTimers();
        expect(lastSent()).toMatchObject({ column: 1, filePath: 'b.sl' });
        own.dispose();
        expect(lastSent()).toBeNull();
    });

    it('sends only the new place of a caret whose click ends a follow', () => {
        followPeer('ana');
        vi.advanceTimersByTime(1000);
        updateCursor.mockClear();
        surface.editor.focus();
        moveCaret(9);
        vi.runAllTimers();
        expect(sentColumns()).toEqual([9]);
    });

    it("sends what a peer's edit moves only if the edit replaced its text", () => {
        const anchors = { end: [2], start: [1] };
        setSessionEditorBinding({
            encodeRelPos: (_: string, at: number) =>
                at === 2 ? anchors.start : anchors.end,
        } as unknown as SessionEditorBinding);
        const select = (endColumn: number) =>
            surface.editor.setSelection({
                endColumn,
                endLineNumber: 1,
                startColumn: 3,
                startLineNumber: 1,
            });
        const peerEdits = (edit: () => void) => {
            setSessionApplyingRemote(true);
            edit();
            setSessionApplyingRemote(false);
            own.onTextChanged();
            vi.runAllTimers();
        };
        select(8);
        vi.runAllTimers();
        updateCursor.mockClear();
        peerEdits(() => select(9));
        expect(updateCursor).not.toHaveBeenCalled();

        peerEdits(() => {
            anchors.end = [3];
        });
        peerEdits(() => {
            anchors.start = [4];
        });
        expect(
            updateCursor.mock.calls.map(([cursor]) => [
                cursor.column,
                cursor.selectionStartRelPos,
                cursor.selectionEndRelPos,
            ]),
        ).toEqual([
            [9, [1], [3]],
            [9, [4], [3]],
        ]);
    });

    it('sends what is selected, by its place in the shared text', () => {
        bindText(() => null);
        const selection = {
            endColumn: 8,
            endLineNumber: 1,
            startColumn: 3,
            startLineNumber: 1,
        };
        surface.editor.setSelection(selection);
        vi.runAllTimers();
        expect(lastSent()).toEqual({
            column: 8,
            filePath: 'a.sl',
            lineNumber: 1,
            relPos: [7],
            selection,
            selectionEndRelPos: [7],
            selectionStartRelPos: [2],
        });
    });

    it('takes it back when the editor shows a file no one shares', () => {
        moveCaret(4);
        show('/elsewhere/own.sl');
        expect(lastSent()).toBeNull();
        vi.runAllTimers();
        expect(lastSent()).toBeNull();
    });
});
