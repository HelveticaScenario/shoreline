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

import type {
    RemoteCursorState,
    SessionSnapshot,
} from '../../../shared/sessionTypes';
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

const CONTENT_TEXT = 6;
const SCROLLBAR = 11;

/** An editor on one long line of text per file, with its events to fire. */
class FakeEditor {
    file = 'a.sl';
    position = { column: 1, lineNumber: 1 };
    focused = false;
    readonly revealed: number[] = [];
    private readonly handlers = new Map<string, Set<(e: unknown) => void>>();
    private readonly on = (name: string) => (cb: (e: never) => void) => {
        const set = this.handlers.get(name) ?? new Set();
        this.handlers.set(name, set.add(cb as (e: unknown) => void));
        return { dispose: () => set.delete(cb as (e: unknown) => void) };
    };
    fire(name: string, event: unknown = {}): void {
        for (const cb of [...(this.handlers.get(name) ?? [])]) {
            cb(event);
        }
    }

    readonly api = {
        focus: () => (this.focused = true),
        getModel: () => ({
            getOffsetAt: (p: { column: number }) => p.column - 1,
            getPositionAt: (offset: number) => ({
                column: offset + 1,
                lineNumber: 1,
            }),
            uri: { path: `/ws/${this.file}` },
            validatePosition: (p: RemoteCursorState) => ({
                column: p.column,
                lineNumber: p.lineNumber,
            }),
        }),
        getPosition: () => this.position,
        getSelection: () => ({ isEmpty: () => true }),
        hasTextFocus: () => this.focused,
        onDidChangeCursorSelection: this.on('selection'),
        onDidChangeModel: this.on('model'),
        onDidChangeModelContent: this.on('content'),
        onMouseDown: this.on('mouse'),
        revealPositionInCenterIfOutsideViewport: (p: { column: number }) =>
            this.revealed.push(p.column),
        setPosition: (p: { column: number; lineNumber: number }) => {
            this.position = p;
            this.fire('selection', { source: 'api' });
        },
    } as never;
}

const monaco = {
    editor: { MouseTargetType: { CONTENT_EMPTY: 7, CONTENT_TEXT } },
} as never;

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

const cursorAt = (peerId: string, column: number, filePath = 'a.sl') =>
    updateSessionPeerCursor(peerId, { column, filePath, lineNumber: 1 });

let editor: FakeEditor;
let detach: () => void;
const showFile =
    vi.fn<(path: string, isWanted: () => boolean) => Promise<void>>();
const onJumpFailed = vi.fn();

const attach = () => {
    detach = attachPeerFollow(editor.api, monaco, { onJumpFailed, showFile });
};

/** Show `file` and attach again, as the app does for each buffer it shows. */
const showBuffer = (file: string) => {
    detach();
    editor.file = file;
    editor.fire('model');
    attach();
};

beforeEach(() => {
    showFile.mockReset().mockResolvedValue();
    onJumpFailed.mockReset();
    updateCursor.mockReset();
    shared = ['a.sl', 'b.sl', 'c.sl'];
    editor = new FakeEditor();
    connect('ana', 'ben');
    attach();
});

afterEach(() => {
    detach();
    releasePeer();
    setSessionEditorBinding(null);
    setSessionSnapshot({
        ...getSessionBridgeState().snapshot,
        peers: [],
        role: null,
        status: 'disconnected',
    });
    vi.useRealTimers();
});

describe('jumping to a peer', () => {
    it('takes the caret to their cursor once', () => {
        cursorAt('ana', 12);
        jumpToPeer('ana');
        expect(editor.position.column).toBe(12);
        expect(editor.revealed).toEqual([12]);
        expect(editor.focused).toBe(true);
        expect(getPeerTarget()).toBeNull();
        cursorAt('ana', 20);
        expect(editor.position.column).toBe(12);
    });

    it('waits for their file, and for its shared text to load', () => {
        let offset: number | null = null;
        setSessionEditorBinding({
            resolveRelPos: () => offset,
        } as unknown as SessionEditorBinding);
        updateSessionPeerCursor('ana', {
            column: 1,
            filePath: 'b.sl',
            lineNumber: 1,
            relPos: [1],
        });
        jumpToPeer('ana');
        expect(showFile).toHaveBeenCalledWith('b.sl', expect.any(Function));
        showBuffer('b.sl');
        expect(editor.revealed).toEqual([]);
        offset = 30;
        notifySessionDocChanged();
        expect(editor.position.column).toBe(31);
    });

    it('is dropped, and says so, when their file does not open', async () => {
        showFile.mockRejectedValue(new Error('gone'));
        cursorAt('ana', 3, 'b.sl');
        jumpToPeer('ana');
        await vi.waitFor(() =>
            expect(onJumpFailed).toHaveBeenCalledWith('ana', 'b.sl'),
        );
        expect(getPeerTarget()).toBeNull();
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
        expect(onJumpFailed).toHaveBeenCalledWith('ana', 'b.sl');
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
        expect(editor.revealed).toEqual([12, 40]);
        expect(editor.position.column).toBe(1);
        expect(editor.focused).toBe(false);
    });

    it('stays put until their cursor moves', () => {
        cursorAt('ana', 12);
        followPeer('ana');
        cursorAt('ben', 50);
        notifySessionDocChanged();
        cursorAt('ana', 12);
        expect(editor.revealed).toEqual([12]);
    });

    it('goes with them to another file, only while that is where they are', () => {
        cursorAt('ana', 12);
        followPeer('ana');
        cursorAt('ana', 5, 'b.sl');
        const [, isWanted] = showFile.mock.calls[0];
        expect(isWanted()).toBe(true);
        showBuffer('b.sl');
        expect(editor.revealed).toEqual([12, 5]);
        expect(getFollowedPeerId()).toBe('ana');
        cursorAt('ana', 5, 'c.sl');
        expect(isWanted()).toBe(false);
    });

    it('waits while they have no cursor', () => {
        followPeer('ana');
        updateSessionPeerCursor('ana', null);
        expect(getFollowedPeerId()).toBe('ana');
        cursorAt('ana', 7);
        expect(editor.revealed).toEqual([7]);
    });

    it.each([
        ['a click in the text', 'mouse', { target: { type: CONTENT_TEXT } }],
        ['a caret moved by key', 'selection', { source: 'keyboard' }],
        ['a jump inside the file', 'selection', { source: 'api' }],
    ])('ends with %s', (_, name, event) => {
        followPeer('ana');
        editor.fire(name, event);
        expect(getFollowedPeerId()).toBeNull();
    });

    it("ends with the user's own edit, not with a peer's or a slider's", () => {
        followPeer('ana');
        editor.fire('content');
        editor.focused = true;
        setSessionApplyingRemote(true);
        editor.fire('content');
        setSessionApplyingRemote(false);
        expect(getFollowedPeerId()).toBe('ana');
        editor.fire('content');
        expect(getFollowedPeerId()).toBeNull();
    });

    it('goes on through scrolling, edits, folds and a buffer being shown', () => {
        followPeer('ana');
        editor.fire('mouse', { target: { type: SCROLLBAR } });
        for (const source of [
            'model',
            'modelChange',
            'restoreState',
            'viewModel',
        ]) {
            editor.fire('selection', { source });
        }
        expect(getFollowedPeerId()).toBe('ana');
    });

    it('ends when they leave, and when someone else is followed', () => {
        followPeer('ana');
        connect('ben');
        expect(getFollowedPeerId()).toBeNull();
        followPeer('ben');
        connect('ana', 'ben');
        followPeer('ana');
        expect(getFollowedPeerId()).toBe('ana');
    });
});

describe("telling the others about this user's caret", () => {
    const lastSent = () => updateCursor.mock.lastCall?.[0];
    const broadcast = () =>
        new CursorBroadcast(editor.api, {
            bufferIdOf: () => editor.file,
            encodeRelPos: () => undefined,
        });

    it('leaves it where it was while a follow moves through files', () => {
        vi.useFakeTimers();
        const own = broadcast();
        vi.runAllTimers();
        expect(lastSent()).toMatchObject({ filePath: 'a.sl' });
        cursorAt('ana', 5, 'b.sl');
        followPeer('ana');
        showBuffer('b.sl');
        vi.runAllTimers();
        expect(updateCursor).toHaveBeenCalledOnce();

        own.renamePath({ newPath: 'z.sl', oldPath: 'a.sl' });
        expect(lastSent()).toMatchObject({ filePath: 'z.sl' });

        editor.position = { column: 9, lineNumber: 1 };
        releasePeer();
        vi.runAllTimers();
        expect(lastSent()).toMatchObject({ column: 9, filePath: 'b.sl' });
        own.dispose();
        expect(lastSent()).toBeNull();
    });

    it('takes it back when its file leaves the shared tabs', () => {
        const own = broadcast();
        followPeer('ana');
        shared = ['b.sl', 'z.sl'];
        connect('ana', 'ben', 'cy');
        expect(lastSent()).toBeNull();
        updateCursor.mockClear();
        connect('ana', 'ben', 'cy', 'dee');
        own.renamePath({ newPath: 'elsewhere.sl', oldPath: 'a.sl' });
        expect(updateCursor).not.toHaveBeenCalled();
        // The tabs may be renamed before the file is.
        own.renamePath({ newPath: 'z.sl', oldPath: 'a.sl' });
        expect(lastSent()).toMatchObject({ filePath: 'z.sl' });
        own.dispose();
    });

    it('repeats it for someone who joins', () => {
        const own = broadcast();
        updateCursor.mockClear();
        connect('ana', 'ben');
        expect(updateCursor).not.toHaveBeenCalled();
        connect('ana', 'ben', 'cy');
        expect(lastSent()).toMatchObject({ filePath: 'a.sl' });
        own.dispose();
    });
});
