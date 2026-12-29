import { afterEach, expect, test } from 'vitest';
import { applyEdits } from '@shoreline/lang';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';
import { setSessionEditorBinding } from '../../session/sessionEditorBinding';
import { applyRemoteCodePreview } from '../remoteControlPreview';
import {
    beginSlotRun,
    clearSlotRunState,
    getSlotRunState,
    recordSlotRun,
} from '../slotRunState';

const SONG = 'song.sl';

const eq = (note: string, gain: number) =>
    `$eq($saw('${note}'), { sections: [{ type: 'peak', freq: '1000hz', gain: ${gain} }] })`;
const mix = (...eqs: string[]) => `m: $mix([${eqs.join(', ')}])`;
const [a, b, c] = [eq('c2', 1), eq('e2', 2), eq('g2', 3)];

afterEach(() => {
    setSessionEditorBinding(null);
    clearSlotRunState();
});

/** A peer drags the gain of the first EQ of `live` to -0.5 while `playing` plays. */
function dragged(playing: string, live: string): string | null {
    let text = live;
    setSessionEditorBinding({
        applyCodePreviewEdits: (_bufferId, edits) => {
            text = applyEdits(text, edits).text;
            return true;
        },
        encodeRelPos: () => undefined,
        getModelText: () => text,
        rename: () => {},
        resolveRelPos: () => live.indexOf('$eq'),
        resyncModel: () => {},
        syncLocalPreviewToYjs: () => false,
    });
    recordSlotRun(
        beginSlotRun({ bufferId: SONG, source: playing, sourceId: SONG }),
    );
    for (let step = 1; step <= 5; step++) {
        applyRemoteCodePreview(
            {
                bufferPath: SONG,
                kind: 'inlinePanel',
                live: true,
                panelIndex: 0,
                panelKind: 'eq',
                params: {},
                previewIntent: {
                    anchorOffset: live.indexOf('$eq'),
                    anchorRelPos: [0],
                    bufferPath: SONG,
                    kind: 'eq',
                    ops: [
                        {
                            field: 'gain',
                            index: 0,
                            kind: 'set',
                            value: { text: String(-step / 10) },
                        },
                    ],
                    target: { count: 1, list: null, listCount: 0 },
                },
            },
            SONG,
            CODE_STYLE,
        );
    }
    expect(text).toBe(live.replace(c, eq('g2', -0.5)));
    return getSlotRunState().source;
}

test("a peer's EQ drag stays out of a deleted EQ whose place its own took", () => {
    expect(dragged(mix(a, b, c), mix(c, b))).toBe(mix(a, b, c));
});

test("a peer's EQ drag plays in its own EQ once those before it are deleted", () => {
    expect(dragged(mix(a, b, c), mix(c))).toBe(mix(a, b, eq('g2', -0.5)));
});
