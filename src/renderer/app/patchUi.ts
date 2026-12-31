import type { editor, IRange } from 'monaco-editor';
import type { PatchLocation } from '@shoreline/lang';
import type { DSLExecuteResult, StepLocations } from '../../shared/ipcTypes';
import type { ButtonDefinition } from '../../shared/dsl/buttonTypes';
import {
    type ScopeTriggerMode,
    groupScopeLanes,
} from '../../shared/dsl/scopeConstants';
import type { SliderDefinition } from '../../shared/dsl/sliderTypes';
import type { VuMeterDef } from '../../shared/dsl/vuMeterTypes';
import type { VideoStripDef } from '../../shared/video/videoMix';
import type { EqPanelController } from '../eq/eqPanelController';
import type { PanelRuntime } from '../eq/eqPanelRuntime';
import { disposeAnchors, type PanelSetup } from '../inlinePanel/panelSetup';
import type { KeyframesPanelController } from '../keyframes/keyframesPanelController';
import type { KeyframesPanel } from '../keyframes/keyframesPanelRuntime';
import { allStrips, type MixerStrip } from '../mixer/mixerStore';
import type { ScopeStereoCell, ScopeView } from '../types/editor';
import { type ControlAnchors, createControlAnchors } from './controlAnchors';
import {
    type ModelAnchors,
    type ModelRanges,
    createModelAnchors,
    createModelRanges,
} from './modelAnchors';
import { remapPath } from './remapPath';
import { scopeBufferKeyFromLane } from './scopeFrames';
import { resolveScopeCallRange } from './scopeCallRange';
import {
    type VideoPreviewAnchors,
    createVideoPreviewAnchors,
} from './videoPreviewAnchors';

type CodeEditor = editor.IStandaloneCodeEditor;

/** What the editor and control panel show of the running patch. */
export interface RunningPatchUi {
    scopeViews: ScopeView[];
    /** Tracked ranges spanning each scope() call, which Monaco moves as the
     *  document is edited; `ScopeView.decorationIndex` indexes them. */
    scopeDecorations: ModelRanges | null;
    sliderDefs: SliderDefinition[];
    buttonDefs: ButtonDefinition[];
    /** Anchors on the patch's control calls. */
    controlAnchors: ControlAnchors | null;
    /** The patch's `$v.preview` panels. */
    videoPreviews: VideoPreviewAnchors;
    /** Where the patch's pattern steps are written; null with no patch. */
    stepLocations: StepLocations | null;
    /** Stable id of the buffer the patch was evaluated from. */
    sourceId: string | null;
}

/** Everything one patch run puts on screen, built when the patch is
 *  submitted and shown once the audio thread applies it. */
export interface PatchUi extends RunningPatchUi {
    /** Path identity (`getBufferId`) of the buffer this patch ran from. */
    bufferId: string;
    vuOutputs: VuMeterDef[];
    /** The engine's id of the patch, which reads its video mix and names it
     *  in a mute or solo click. */
    updateId: number | undefined;
    /** The video mixer's strips, in line order, then its Main. */
    videoStrips: VideoStripDef[];
    /** One anchor per strip of either mixer on its label's first character,
     *  index-aligned with `allStrips`; the main meter has none. */
    mixerAnchors: ModelAnchors | null;
    /** Whether the engine lets each track be heard or shown, by key. */
    mixerGates: Readonly<Record<string, boolean>>;
    eqPanels: PanelSetup<PanelRuntime>;
    keyframesPanels: PanelSetup<KeyframesPanel>;
}

export const NO_PATCH_UI: RunningPatchUi = {
    buttonDefs: [],
    controlAnchors: null,
    scopeDecorations: null,
    scopeViews: [],
    sliderDefs: [],
    sourceId: null,
    stepLocations: null,
    videoPreviews: { decorations: null, zones: [] },
};

function buildScopes(
    result: DSLExecuteResult,
    editorInstance: CodeEditor | null,
    file: string,
): Pick<RunningPatchUi, 'scopeViews' | 'scopeDecorations'> {
    const model = editorInstance?.getModel();
    const scopeViews: ScopeView[] = [];
    const ranges: IRange[] = [];
    // A view whose call site cannot be resolved (source edited during the
    // async round-trip) gets no decoration and a null decorationIndex: its
    // zone is hidden.
    const decorationIndexAt = (
        loc: PatchLocation | undefined,
    ): number | null => {
        const range =
            model && loc
                ? resolveScopeCallRange(
                      model,
                      loc,
                      result.callEndLines?.[loc.offset],
                  )
                : null;
        return range ? ranges.push(range) - 1 : null;
    };
    (result.appliedPatch?.scopes ?? []).forEach((scope, i) => {
        // Panel feeds (the EQ spectrum) have no view of their own.
        if (scope.headless) {
            return;
        }
        const rangeExplicit = Boolean(scope.rangeExplicit);
        const triggerMode: ScopeTriggerMode =
            scope.triggerThreshold === undefined
                ? 'roll'
                : scope.triggerThreshold[1] === 'Single'
                  ? 'single'
                  : 'trig';
        const triggerThresholdVolts = scope.triggerThreshold
            ? scope.triggerThreshold[0] / 1000
            : 0;
        const triggerSource = scope.triggerSource;
        const timebaseDivision = scope.timebaseDivision;
        const laneKeys = scope.lanes.map((lane) =>
            scopeBufferKeyFromLane(
                lane,
                scope.msPerFrame,
                scope.triggerThreshold,
                triggerSource,
                timebaseDivision,
            ),
        );
        const triggerSourceKey = triggerSource
            ? scopeBufferKeyFromLane(
                  triggerSource,
                  scope.msPerFrame,
                  scope.triggerThreshold,
                  triggerSource,
                  timebaseDivision,
              )
            : undefined;
        const grouped = groupScopeLanes(scope.lanes);
        const singleRow = grouped.length === 1;
        const laneRows: ScopeStereoCell[][] = grouped.map((pair, rowIdx) =>
            pair.right !== undefined
                ? [
                      {
                          laneKey: laneKeys[pair.left],
                          sideLabel: 'L',
                          triggerSpec: singleRow ? 'L' : [rowIdx, 'L'],
                      },
                      {
                          laneKey: laneKeys[pair.right],
                          sideLabel: 'R',
                          triggerSpec: singleRow ? 'R' : [rowIdx, 'R'],
                      },
                  ]
                : [{ laneKey: laneKeys[pair.left], triggerSpec: rowIdx }],
        );
        scopeViews.push({
            decorationIndex: decorationIndexAt(scope.sourceLocation),
            file,
            height: scope.height,
            key:
                laneKeys.length > 0
                    ? `scope:${i}:${laneKeys.join('+')}`
                    : `scope:${i}:empty`,
            laneKeys,
            laneRows,
            range: scope.range ?? [-5, 5],
            rangeExplicit,
            split: scope.split ?? null,
            timebase:
                timebaseDivision === 'beat' || timebaseDivision === 'bar'
                    ? timebaseDivision
                    : scope.msPerFrame > 0
                      ? scope.msPerFrame
                      : undefined,
            triggerMode,
            triggerSourceKey,
            triggerThresholdVolts,
        });
    });
    (result.pianorolls ?? []).forEach((pianoroll, i) => {
        scopeViews.push({
            decorationIndex: decorationIndexAt(pianoroll.sourceLocation),
            file,
            key: `pianoroll:${i}:${pianoroll.moduleId}`,
            pianoroll,
        });
    });
    return {
        scopeDecorations:
            model && ranges.length > 0
                ? createModelRanges(model, ranges)
                : null,
        scopeViews,
    };
}

function buildMixerAnchors(
    model: editor.ITextModel | null | undefined,
    strips: MixerStrip[],
): ModelAnchors | null {
    if (!model || strips.length === 0) {
        return null;
    }
    return createModelAnchors(
        model,
        strips.map(({ sourceLocation: loc }) => {
            return loc
                ? {
                      column: loc.column,
                      line: Math.min(loc.line, model.getLineCount()),
                  }
                : null;
        }),
    );
}

/**
 * Build the UI of a successful patch run against the editor's document:
 * `file` is the path identity and `sourceId` the stable id of the buffer it
 * was evaluated from.
 */
export function buildPatchUi(
    result: DSLExecuteResult,
    editorInstance: CodeEditor | null,
    eqController: EqPanelController,
    keyframesController: KeyframesPanelController,
    file: string,
    sourceId: string | null,
): PatchUi {
    const model = editorInstance?.getModel();
    const vuOutputs = (result.appliedPatch?.vuMeters ?? []) as VuMeterDef[];
    const videoStrips = result.videoStrips ?? [];
    const sliderDefs = result.sliders ?? [];
    const buttonDefs = result.buttons ?? [];
    return {
        ...buildScopes(result, editorInstance, file),
        bufferId: file,
        buttonDefs,
        controlAnchors: model
            ? createControlAnchors(model, [
                  ...sliderDefs.map((s) => ({
                      fnName: '$slider',
                      moduleId: s.moduleId,
                      sourceLocation: s.sourceLocation,
                  })),
                  ...buttonDefs.map((b) => ({
                      fnName: b.mode === 'gate' ? '$btn' : '$toggleBtn',
                      moduleId: b.moduleId,
                      sourceLocation: b.sourceLocation,
                  })),
              ])
            : null,
        eqPanels: eqController.stage(result, editorInstance, sourceId),
        keyframesPanels: keyframesController.stage(
            result,
            editorInstance,
            sourceId,
        ),
        mixerAnchors: buildMixerAnchors(
            model,
            allStrips({ outputs: vuOutputs, videoStrips }),
        ),
        mixerGates: result.mixerGates ?? {},
        sliderDefs,
        sourceId,
        stepLocations: result.stepLocations ?? null,
        updateId: result.updateId,
        videoPreviews: editorInstance
            ? createVideoPreviewAnchors(
                  editorInstance,
                  result.videoPreviews ?? [],
                  result.callEndLines,
                  file,
              )
            : { decorations: null, zones: [] },
        videoStrips,
        vuOutputs,
    };
}

/** `ui` with its editor views at the path its buffer has once `oldPath` moves
 *  to `newPath`. */
export function withPathMoved<Ui extends RunningPatchUi>(
    ui: Ui,
    oldPath: string,
    newPath: string,
): Ui {
    const moved = <View extends { file: string }>(view: View): View => ({
        ...view,
        file: remapPath(view.file, oldPath, newPath),
    });
    return {
        ...ui,
        scopeViews: ui.scopeViews.map(moved),
        videoPreviews: {
            ...ui.videoPreviews,
            zones: ui.videoPreviews.zones.map(moved),
        },
    };
}

/** Drop the editor decorations of a patch UI that is leaving the screen. */
export function releaseRunningPatchUi(ui: RunningPatchUi): void {
    ui.scopeDecorations?.clear();
    ui.controlAnchors?.clear();
    ui.videoPreviews.decorations?.clear();
}

/** Drop everything a patch UI that never reached the screen holds. */
export function disposePatchUi(ui: PatchUi | null): void {
    if (!ui) {
        return;
    }
    releaseRunningPatchUi(ui);
    ui.mixerAnchors?.clear();
    disposeAnchors(ui.eqPanels);
    disposeAnchors(ui.keyframesPanels);
}
