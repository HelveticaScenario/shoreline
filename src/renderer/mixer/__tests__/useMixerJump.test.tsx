// @vitest-environment jsdom

import { createElement } from 'react';
import { expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import type { EditorBuffer } from '../../types/editor';
import { createModelAnchors } from '../../app/modelAnchors';
import { useMixerJump } from '../useMixerJump';
import { mixerOn, SOURCE_ID, track } from './mixerHarness';

const buffer = (filePath: string): EditorBuffer => ({
    content: '',
    dirty: false,
    filePath,
    id: `id of ${filePath}`,
    kind: 'file',
    savedContent: '',
});

/** The jump of a mixer on `lead`, in an editor that shows `other.sl`. */
function jumping() {
    const on = mixerOn("\nlead: $saw('c2')\n", [track('lead')]);
    const buffers = [buffer(on.path), buffer('other.sl')];
    const jumpTo = vi.fn();
    const showBuffer = vi.fn();
    let jump!: (key: string) => void;
    function Jump({ visible }: { visible: string }) {
        jump = useMixerJump({
            buffers,
            jumpTo: (offset) => jumpTo(offset),
            mixer: on.mixer,
            showBuffer,
            visibleBufferId: visible,
        });
        return null;
    }
    const show = (visible: string) =>
        void mount(createElement(Jump, { visible }));
    show('other.sl');
    return {
        ...on,
        jump: () => jump('lead'),
        jumpTo,
        show,
        showBuffer,
    };
}

test("a jump shows the tracks' buffer, then goes to the label", () => {
    const { jump, jumpTo, path, show, showBuffer } = jumping();
    jump();
    expect(showBuffer.mock.calls).toEqual([[path]]);
    expect(jumpTo).not.toHaveBeenCalled();
    show(path);
    expect(jumpTo.mock.calls).toEqual([[1]]);
});

test('a jump to a label that is gone moves the cursor at no later update', () => {
    const { jump, jumpTo, mixer, model, path, show, showBuffer } = jumping();
    const update = (line: number | null) =>
        mixer.commit({
            anchors: createModelAnchors(model, [
                line === null ? null : { column: 1, line },
            ]),
            bufferPath: path,
            outputs: [track('lead')],
            sourceId: SOURCE_ID,
            videoStrips: [],
        });
    update(null);
    jump();
    show(path);
    jump();
    expect(showBuffer).toHaveBeenCalledOnce();
    update(2);
    show(path);
    expect(jumpTo).not.toHaveBeenCalled();
});
