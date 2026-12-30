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
    activeSessionBufferPath: (path) => path ?? null,
    fromSessionBufferPath: (path) => path,
}));

import { applyEdits } from '@shoreline/lang';
import { setSessionEditorBinding } from '../../session/sessionEditorBinding';
import { mixerOn, track } from './mixerHarness';

afterEach(() => setSessionEditorBinding(null));

const PATCH = "bass: $saw('c2').track({ gain: 4 })\nlead: $saw('c4')\n";

/** A mixer in a session whose previews change `text()` alone. */
function sessionMixer() {
    let text = PATCH;
    const { mixer, showOther } = mixerOn(PATCH, [track('bass'), track('lead')]);
    setSessionEditorBinding({
        applyCodePreviewEdits(_id, edits) {
            text = edits.reduce(
                (now, edit) => applyEdits(now, [edit]).text,
                text,
            );
            return true;
        },
        encodeRelPos: () => undefined,
        getModelText: () => text,
        rename: () => {},
        resolveRelPos: () => null,
        resyncModel: () => {},
        syncLocalPreviewToYjs: () => true,
    });
    return { mixer, showOther, text: () => text };
}

test.each([
    ['the editor shows', false],
    ['the editor does not show', true],
])('a session drag of a fader whose code %s reads it once', (_, hidden) => {
    const { mixer, showOther, text } = sessionMixer();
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
