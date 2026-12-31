import { act } from 'react';
import type { editor } from 'monaco-editor';
import { afterEach, beforeEach, vi } from 'vitest';

vi.mock('../../monaco/slotDiffHighlights.css', () => ({}));
vi.mock('../../../app/moduleSchemasStore', () => {
    const schemas: [] = [];
    return { useModuleSchemas: () => schemas };
});

import '../../../app/__tests__/realTextModel';
import { mount, unmount } from '../../../__tests__/mount';
import { CONTROL_SETTLE_MS } from '../../../app/controlWrites';
import { EditGesture } from '../../../app/editGesture';
import {
    beginSlotRun,
    type PendingSlotRun,
    clearSlotRunState,
    recordSlotRun,
    syncCommittedControlIntent,
} from '../../../app/slotRunState';
import {
    getSessionBridgeState,
    setSessionSnapshot,
} from '../../../session/sessionBridge';
import { PEER_PALETTE } from '../../../../shared/palette';
import type { SessionPeer } from '../../../../shared/sessionTypes';
import { layoutEditor, monaco } from '../../monaco/__tests__/layoutEditor';
import { useSlotDiffHighlights } from '../useSlotDiffHighlights';

export const SONG = '/song.sl';
export const PASS_MS = 100;
const solo = getSessionBridgeState().snapshot;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
    unmount();
    clearSlotRunState();
    setSessionSnapshot(solo);
    vi.useRealTimers();
});

export const wait = (ms = PASS_MS) =>
    act(() => void vi.advanceTimersByTime(ms));
/** Waits for the pass that comes after controls hold still. */
export const waitForControls = () => {
    wait(CONTROL_SETTLE_MS);
    wait();
};
export const begin = (source: string) =>
    beginSlotRun({ bufferId: SONG, source, sourceId: SONG });
export const land = (run: string | PendingSlotRun) =>
    act(() => recordSlotRun(typeof run === 'string' ? begin(run) : run));

function Highlights({
    editor,
    showPlayingCode = true,
}: {
    editor: editor.IStandaloneCodeEditor;
    showPlayingCode?: boolean;
}) {
    useSlotDiffHighlights({ editor, monaco, showPlayingCode });
    return null;
}

/** Changes the setting that shows the code that plays beside edits. */
export const setShowPlayingCode = (
    { editor }: ReturnType<typeof layoutEditor>,
    showPlayingCode: boolean,
) => mount(<Highlights editor={editor} showPlayingCode={showPlayingCode} />);

/** An editor that shows `live` of a song of which `playing` plays. */
export function songEditor(playing: string, live: string, caretLine = 1) {
    const song = layoutEditor(live, SONG);
    song.moveCaret(caretLine);
    mount(<Highlights editor={song.editor} />);
    land(playing);
    wait();
    return song;
}

/** The offset of the end of `code` in the text of `song`. */
export const endOf = (song: ReturnType<typeof layoutEditor>, code: string) =>
    song.text().indexOf(code) + code.length;

/** Moves the slider of track `s`, which writes its value in what plays. */
export const moveSlider = (value: number) =>
    act(() =>
        syncCommittedControlIntent(SONG, {
            bufferPath: SONG,
            group: ['s'],
            kind: 'slider',
            label: 'x',
            value,
        }),
    );

/** Moves the Main fader, which writes its value in what plays. */
export const moveMain = (value: number) =>
    act(() =>
        syncCommittedControlIntent(SONG, {
            action: { type: 'gain', value },
            bufferPath: SONG,
            kind: 'mixer',
            main: true,
            trackKey: 'main',
        }),
    );

/** Adds `line` at the end of `song`, as a control does that has no code yet. */
export function addLine(
    song: ReturnType<typeof layoutEditor>,
    line: string,
): void {
    const end = song.text().length;
    const gesture = new EditGesture(song.editor.getModel()!);
    act(() =>
        song.write(() => gesture.write({ end, start: end, text: `${line}\n` })),
    );
}

/** Drags the number after `code` of `song` through `values`, a frame apart. */
export function dragNumber(
    song: ReturnType<typeof layoutEditor>,
    code: string,
    values: readonly number[],
    onStep: (value: number) => void = () => {},
): void {
    const start = endOf(song, code);
    const end = start + /^[\d.]+/.exec(song.text().slice(start))![0].length;
    const gesture = new EditGesture(song.editor.getModel()!);
    for (const value of values) {
        act(() =>
            song.write(() =>
                gesture.writeLiterals(
                    [{ key: 'value', text: () => String(value) }],
                    () => new Map([['value', { end, start }]]),
                ),
            ),
        );
        onStep(value);
        wait(16);
    }
}

export const ANA: SessionPeer = {
    color: PEER_PALETTE[0],
    id: 'ana',
    name: 'Ana',
    role: 'guest',
};

/** Tells the window that it shares `/song.sl` with `peers`, who claim edits. */
export const share = (
    peers: SessionPeer[],
    owners: Record<string, string> = {},
) =>
    act(() =>
        setSessionSnapshot({
            ...solo,
            claims: {
                'song.sl': Object.fromEntries(
                    Object.entries(owners).map(([slotId, peerId]) => [
                        slotId,
                        { peerId, slotId },
                    ]),
                ),
            },
            peers,
            role: 'host',
            selfId: 'me',
            status: 'connected',
            workspaceRoot: '/',
        }),
    );
