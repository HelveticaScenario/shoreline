import type { editor } from 'monaco-editor';
import {
    alignLines,
    songLines,
    type SongLine,
} from '../../shared/song/songLines';
import { createModelRanges, type ModelRanges } from '../app/modelAnchors';

/**
 * Follows the cue lines of a song run through the edits made since it
 * began. The song's state names lines of the script as the run read it,
 * and its cue lines' text, which finds each in the model when the run is
 * first seen, edits made before then included; a tracked range on each
 * says where that line is now.
 */
export class SongLineTracker {
    private runId: number | null = null;
    /** The run's lines found in the model, the `i`th tracked by range `i`. */
    private lines: number[] = [];
    private ranges: ModelRanges | null = null;

    constructor(private readonly model: editor.ITextModel) {}

    /** Tracks the lines of run `runId`, `lines` its cue lines, finding them in the model when the run is new. */
    follow(runId: number | null, lines: readonly SongLine[]): void {
        if (runId === this.runId) {
            return;
        }
        this.runId = runId;
        this.ranges?.clear();
        const found =
            runId === null || this.model.isDisposed()
                ? new Map<number, number>()
                : alignLines(lines, songLines(this.model.getValue()));
        this.lines = [...found.keys()];
        this.ranges =
            found.size === 0
                ? null
                : createModelRanges(
                      this.model,
                      [...found.values()].map((line) => ({
                          endColumn: this.model.getLineMaxColumn(line),
                          endLineNumber: line,
                          startColumn: 1,
                          startLineNumber: line,
                      })),
                  );
    }

    /**
     * Where line `line` of the run is now: a tracked line where its range
     * went, null once its text is gone; any other line moves with the
     * nearest tracked line above it, or below it when none above is left.
     */
    lineOf(line: number): number | null {
        if (this.model.isDisposed()) {
            return null;
        }
        const index = this.lines.indexOf(line);
        if (index >= 0) {
            return this.trackedLine(index);
        }
        const nearest = (above: boolean) => {
            let best: { from: number; now: number } | null = null;
            for (const [i, from] of this.lines.entries()) {
                const now = above === from < line ? this.trackedLine(i) : null;
                const closer =
                    best === null ||
                    Math.abs(line - from) < Math.abs(line - best.from);
                if (now !== null && closer) {
                    best = { from, now };
                }
            }
            return best;
        };
        const anchor = nearest(true) ?? nearest(false);
        const moved = line + (anchor ? anchor.now - anchor.from : 0);
        return moved >= 1 && moved <= this.model.getLineCount() ? moved : null;
    }

    dispose(): void {
        this.follow(null, []);
    }

    private trackedLine(index: number): number | null {
        const range = this.ranges?.getRange(index) ?? null;
        return range === null || range.isEmpty() ? null : range.startLineNumber;
    }
}
