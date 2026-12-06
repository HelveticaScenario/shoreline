import type { ScopeSplit } from '@modular/core';
import type { PianorollDef } from '../../shared/dsl/pianorollTypes';
import type { VideoPreviewView } from '../../shared/video/videoGraph';
export type EditorBuffer =
    | {
          kind: 'file';
          id: string;
          filePath: string;
          content: string;
          /**
           * Content last known to be on disk, or null until it has been read
           * (a buffer restored from storage). `dirty` is true exactly when
           * this is null or differs from `content`.
           */
          savedContent: string | null;
          dirty: boolean;
          isPreview?: boolean;
      }
    | {
          kind: 'untitled';
          id: string;
          content: string;
          dirty: boolean;
          isPreview?: boolean;
      };

export type FileBuffer = Extract<EditorBuffer, { kind: 'file' }>;

export type UnsavedBufferSnapshot =
    | {
          kind: 'file';
          id: string;
          filePath: string;
          content: string;
          /** The buffer's `savedContent`; absent when it was unknown. */
          savedContent?: string;
      }
    | {
          kind: 'untitled';
          id: string;
          content: string;
      };

/** A view the editor shows under a call: an oscilloscope or a piano roll. */
export type ScopeView = {
    key: string;
    file: string;
    /**
     * Index of this view's tracked range in the scope decoration collection,
     * or null when the call site could not be resolved — the view then gets
     * no zone in the editor. Carried explicitly so views and decorations
     * never rely on sharing array positions.
     */
    decorationIndex: number | null;
} & (OscilloscopeView | PianorollView);

/** One cell in a `split: 'stereo'` row: a single lane side with an optional `L`/`R` label. */
export interface ScopeStereoCell {
    laneKey: string;
    sideLabel?: 'L' | 'R';
    /** DSL literal identifying this cell for `triggerSource` (e.g. `'L'`, `0`, `[1, 'R']`). */
    triggerSpec?: string;
}

/** A `.scope()`. */
export interface OscilloscopeView {
    range: [number, number];
    laneKeys: string[];
    /** DSL `triggerSource` literal for each entry in `laneKeys`, 1:1. */
    laneSpecs?: string[];
    /** Logical lane rows for `split: 'stereo'`: stereo lanes pair `[L, R]`, mono lanes hold one cell. */
    laneRows?: ScopeStereoCell[][];
    /** Draw each lane on its own canvas, arranged this way; null overlays them on one. */
    split: ScopeSplit | null;
    /** True when the user explicitly passed `range` in `.scope({ range })`. */
    rangeExplicit?: boolean;
    /** Acquisition mode: `'roll'`, `'trig'`, or single-shot `'single'`. */
    triggerMode?: 'roll' | 'trig' | 'single';
    /** Configured trigger threshold in volts (default 0). */
    triggerThresholdVolts?: number;
    /** Buffer key string of the configured master trigger source, if any. */
    triggerSourceKey?: string;
    /** Total zone height in CSS px (default 128 for single-pane). */
    height?: number;
    /** Configured `timebase` (`ms`, `'beat'`, or `'bar'`) when specified in code. */
    timebase?: number | 'beat' | 'bar';
    pianoroll?: undefined;
}

/** A `.pianoroll()`. */
interface PianorollView {
    pianoroll: PianorollDef;
    range?: undefined;
    laneKeys?: undefined;
    laneSpecs?: undefined;
    split?: undefined;
}

/** One `$v.preview` panel in the editor. */
export interface VideoPreviewZone {
    /** Position among the shader's previews; frames carry the same index. */
    index: number;
    view: VideoPreviewView;
    file: string;
    /**
     * Index of this panel's tracked range in the preview decoration
     * collection, or null when the call site could not be resolved — the
     * panel then gets no zone.
     */
    decorationIndex: number | null;
}
