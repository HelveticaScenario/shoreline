import { beforeEach, expect, test } from 'vitest';

import { stubFrames } from '../../app/__tests__/stubFrames';
import { videoMain } from '../../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
import type { EditorBuffer } from '../../types/editor';
import { mixerOn, OTHER_SOURCE, track } from './mixerHarness';

const ID = 'untitled-1';
const MAIN = '__main__';
const outputs = [track(MAIN, { main: true, sourceLocation: undefined })];
const videoStrips = [videoMain(1)];

const file = (filePath: string): EditorBuffer => ({
    content: '',
    dirty: false,
    filePath,
    id: ID,
    kind: 'file',
    savedContent: '',
});
const UNTITLED: EditorBuffer = {
    content: '',
    dirty: false,
    id: ID,
    kind: 'untitled',
};

beforeEach(() => {
    stubFrames();
});

/** A mixer whose Mains came from the untitled buffer `ID`, which is open. */
function onUntitled() {
    const on = mixerOn('lead: $saw(1)\n', outputs, videoStrips);
    const { mixer } = on;
    const { buffer } = mixer.edits;
    mixer.commit({
        anchors: null,
        bufferPath: ID,
        outputs,
        sourceId: ID,
        videoStrips,
    });
    mixer.edits.setVisibleBuffer(ID);
    buffer.follow([UNTITLED]);
    return {
        ...on,
        buffer,
        moveMains: (db: number) => {
            mixer.gain.change(MAIN, db, false);
            mixer.gain.commit(MAIN, false);
            mixer.video.commit(VIDEO_MAIN_KEY, 'opacity', 0.25, false);
        },
    };
}

test('the Mains write to an untitled buffer until it closes, never to the next one', () => {
    const { buffer, calls, mixer, moveMains, other, showOther, text } =
        onUntitled();
    moveMains(-6);
    expect(text()).toContain('$setMainGain(');
    expect(text()).toContain('$v.setMainOpacity(0.25)');

    buffer.follow([]);
    showOther();
    mixer.edits.setVisibleBuffer(ID);
    buffer.follow([UNTITLED]);
    const moves = calls.length;
    moveMains(-3);
    expect(other.text()).toBe(OTHER_SOURCE);
    expect(calls.length).toBeGreaterThan(moves);
});

test('a file saved from an untitled buffer keeps its path as a new buffer takes its id', () => {
    const { buffer } = onUntitled();
    buffer.follow([file('/w/song.sl')]);
    expect(buffer.path).toBe('/w/song.sl');
    buffer.follow([UNTITLED, file('/w/song.sl')]);
    expect(buffer.path).toBe('/w/song.sl');
    buffer.follow([UNTITLED]);
    expect(buffer.path).toBe('/w/song.sl');
    expect(buffer.isShown()).toBe(false);
});

test('a file saved from an earlier untitled buffer never stands in for the next one', () => {
    const { buffer } = onUntitled();
    const earlier = file('/w/earlier.sl');
    buffer.follow([earlier, UNTITLED]);
    buffer.follow([earlier]);
    expect(buffer.path).toBeNull();
});
