import type { editor } from 'monaco-editor';
import { vi } from 'vitest';

import '../../app/__tests__/realTextModel';
import { boundTextModel } from '../../session/__tests__/boundTextModel';
import {
    isTrackStatement,
    parseShoreline,
    type TrackStatement,
} from '@shoreline/lang';
import type { VuMeterDef } from '../../../shared/dsl/vuMeterTypes';
import type { VideoStripEdit } from '@modular/core';
import type { VideoStripDef } from '../../../shared/video/videoMix';
import { CODE_STYLE } from '../../../lang/edits/__tests__/codeStyle';
import { createModelAnchors } from '../../app/modelAnchors';
import { MixerController } from '../MixerController';
import { allStrips } from '../mixerStore';

/** The id of the buffer the harness's tracks are built from. */
export const SOURCE_ID = 'buffer-1';

/** The code of the other buffer the editor can show, whose track shares a
 *  name with one of the tests' own. */
export const OTHER_SOURCE = "lead: $tri('c5')\n";

/** A track's meter with every control editable; `over` replaces fields. */
export function track(key: string, over: Partial<VuMeterDef> = {}): VuMeterDef {
    return {
        baseChannel: 0,
        channels: 2,
        gain: { locked: false, moduleId: `gain-${key}`, value: 5 },
        key,
        label: null,
        moduleId: `tap-${key}`,
        mute: false,
        muteModuleId: `mute-${key}`,
        pan: { locked: false, moduleId: `pan-${key}`, value: 0 },
        portName: 'output',
        solo: false,
        sourceLocation: { column: 1, line: 1, offset: 0 },
        ...over,
    };
}

/** What a mixer shows of a patch that no editor holds. */
export const unplaced = (
    outputs: VuMeterDef[],
    videoStrips: VideoStripDef[] = [],
) => ({
    anchors: null,
    bufferPath: null,
    outputs,
    sourceId: null,
    videoStrips,
});

/** Where the label naming track `name` starts in `model`, or null. */
function labelPosition(model: editor.ITextModel, name: string) {
    const stmt = parseShoreline(model.getValue()).program.body.find(
        (st): st is TrackStatement =>
            isTrackStatement(st) && st.name.value === name,
    );
    if (!stmt) {
        return null;
    }
    const { column, lineNumber } = model.getPositionAt(stmt.label.start);
    return { column, line: lineNumber };
}

/**
 * A mixer showing `outputs` and `videoStrips`, built from `source` in an editor that shows
 * that buffer. `calls` records the engine's `setModuleParam` calls,
 * `muteSoloCalls` its `setMixerMuteSolo` calls, which resolve to
 * `engine.gates`, or to null for an update other than `engine.updateId`, `videoCalls` its `setVideoStrip` calls, and `text()` reads the tracks' buffer, whose path is `path`. `showOther` switches
 * the editor to the buffer `other`.
 */
export function mixerOn(
    source: string,
    outputs: VuMeterDef[],
    videoStrips: VideoStripDef[] = [],
) {
    const document = boundTextModel(source);
    const { model } = document;
    const path = model.uri.toString();
    const other = boundTextModel(OTHER_SOURCE, 'file:///other.sl');
    let shown = model;
    const anchors = createModelAnchors(
        model,
        allStrips({ outputs, videoStrips }).map(({ key }) =>
            labelPosition(model, key),
        ),
    );
    const setModuleParam = vi.fn(
        (_moduleId: string, _moduleType: string, _params: object) =>
            Promise.resolve(),
    );
    const engine = {
        gates: {} as Record<string, boolean>,
        updateId: 1,
    };
    const muteSoloCalls: [string, boolean?, boolean?][] = [];
    const setMixerMuteSolo = (
        updateId: number | undefined,
        ...click: (typeof muteSoloCalls)[number]
    ) => {
        muteSoloCalls.push(click);
        return Promise.resolve(
            updateId === engine.updateId ? engine.gates : null,
        );
    };
    const setVideoStrip = vi.fn(
        (_key: string | null, _edit: VideoStripEdit, _rampSeconds?: number) =>
            Promise.resolve(),
    );
    const mixer = new MixerController({
        setMixerMuteSolo,
        setModuleParam,
        setVideoStrip,
    });
    mixer.edits.attachEditor({
        getModel: () => shown,
        getSelections: () => null,
    } as unknown as editor.IStandaloneCodeEditor);
    mixer.edits.setCodeStyle(CODE_STYLE);
    mixer.edits.setVisibleBuffer(path);
    mixer.commit({
        anchors,
        bufferPath: path,
        outputs,
        sourceId: SOURCE_ID,
        updateId: engine.updateId,
        videoStrips,
    });
    return {
        ...document,
        calls: setModuleParam.mock.calls,
        engine,
        mixer,
        muteSoloCalls,
        other,
        path,
        showOther: () => {
            shown = other.model;
            mixer.edits.setVisibleBuffer(other.model.uri.toString());
        },
        videoCalls: setVideoStrip.mock.calls,
    };
}
