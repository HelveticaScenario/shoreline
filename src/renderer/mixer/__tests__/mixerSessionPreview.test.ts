import { afterEach, expect, test, vi } from 'vitest';

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock(import('../../../lang/statementRecovery'), async (importOriginal) => {
    const original = await importOriginal();
    return {
        ...original,
        parseRecovering: (source) => {
            read(source);
            return original.parseRecovering(source);
        },
    };
});
vi.mock(import('../../session/sessionBridge'), async (importOriginal) => ({
    ...(await importOriginal()),
    activeSessionBufferPath: (path) => (inSession && path) || null,
    fromSessionBufferPath: (path) => path,
}));

import {
    videoMain,
    videoTrack,
} from '../../../shared/video/__tests__/stripState';
import { VIDEO_MAIN_KEY } from '../../../shared/video/videoMix';
import { stubFrames } from '../../app/__tests__/stubFrames';
import { applyPreviewEditsToModel } from '../../session/yjsPreview';
import type { BindableTextModel } from '../../session/yjsModelOps';
import { setSessionEditorBinding } from '../../session/sessionEditorBinding';
import { mixerOn, track } from './mixerHarness';

afterEach(() => {
    setSessionEditorBinding(null);
    inSession = true;
});

const VIDEO = 'back: $v.osc(9)\n$v.setMainOpacity(1)\n';
const PICTURES = [
    videoTrack('back', { sourceLocation: { column: 1, line: 1, offset: 0 } }),
    videoMain(1),
];
const PATCH = "bass: $saw('c2').track({ gain: 4 })\nlead: $saw('c4')\n";

/** Whether the mixer's buffer is in a session. */
let inSession = true;

/** `mixer` in a session, whose previews change its model but not its doc. */
function joined<T extends ReturnType<typeof mixerOn>>(shown: T): T {
    const { model, text } = shown;
    setSessionEditorBinding({
        applyCodePreviewEdits(_id, edits) {
            applyPreviewEditsToModel(
                model as BindableTextModel,
                edits,
                (write) => write(),
            );
            return true;
        },
        encodeRelPos: () => undefined,
        getModelText: text,
        rename: () => {},
        resolveRelPos: () => null,
        resyncModel: () => {},
        syncLocalPreviewToYjs: () => true,
    });
    return shown;
}

test.each([
    ['the editor shows', false],
    ['the editor does not show', true],
])('a session drag of a fader whose code %s reads it once', (_, hidden) => {
    const { mixer, showOther, text } = joined(
        mixerOn(PATCH, [track('bass'), track('lead')]),
    );
    if (hidden) {
        showOther();
    }
    const drag = (db: number) => {
        mixer.gain.change('bass', db, false);
        mixer.gain.change('lead', db, false);
    };
    drag(-3);
    read.mockClear();
    [-6, -12.5, -60].forEach(drag);
    expect(read).not.toHaveBeenCalled();
    expect(text()).toBe(
        "bass: $saw('c2').track({ gain: 0 })\nlead: $saw('c4').track({ gain: 0 })\n",
    );
});

test.each([
    ['in a session', true],
    ['outside one', false],
])('a code-only drag of a video level %s reads its code once', (_, shared) => {
    inSession = shared;
    const frames = stubFrames();
    const shown = mixerOn(VIDEO, [], PICTURES);
    const { mixer, text } = shared ? joined(shown) : shown;
    const drag = (value: number) => {
        mixer.video.change('back', 'opacity', value, true);
        mixer.video.change(VIDEO_MAIN_KEY, 'opacity', value, true);
        frames.next();
    };
    // The first step adds the option, and the next finds its number.
    [0.9, 0.8].forEach(drag);
    read.mockClear();
    [0.7, 0.6, 0.5].forEach(drag);
    expect(read).not.toHaveBeenCalled();
    expect(text()).toBe(
        'back: $v.osc(9).track({ opacity: 0.5 })\n$v.setMainOpacity(0.5)\n',
    );
    expect(mixer.store.ghost('back')).toEqual({ opacity: 0.5 });
});

test('a code-only drag of a video level stops where its code is gone', () => {
    inSession = false;
    const frames = stubFrames();
    const { mixer, model } = mixerOn(VIDEO, [], PICTURES);
    for (const value of [0.9, 0.8]) {
        mixer.video.change('back', 'opacity', value, true);
        frames.next();
    }
    model.setValue('back: $v.osc(9).track(options)\n');
    const edited = model.getValue();
    mixer.video.change('back', 'opacity', 0.7, true);
    frames.next();
    expect(model.getValue()).toBe(edited);
    expect(mixer.store.ghost('back')).toEqual({ opacity: 0.8 });
});
