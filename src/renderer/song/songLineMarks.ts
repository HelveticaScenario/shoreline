import { readSongScript } from '@shoreline/lang';
import type { editor, IDisposable } from 'monaco-editor';
import { cueLabel, writtenCue } from '../../shared/song/songCues';
import type { SongState } from '../../shared/song/songTypes';
import type { CueRef } from '../../song/protocol';
import {
    getTransportSnapshot,
    subscribeTransport,
} from '../app/transportStore';
import { tokens } from '../design/tokens';
import type { Monaco } from '../hooks/useCustomMonaco';
import { SongLineTracker } from './songLineTracker';
import { itemProgress, nextText, progressText } from './songProgress';

/** The script's edits re-read its cue lines once typing pauses. */
const REREAD_DEBOUNCE_MS = 150;

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

const PREVIEW_HOVER =
    'Preview the patch this cue plays, read-only in the patch pane';

/** A literal cue of the script, which its gutter button previews. */
export interface PreviewableCue {
    ref: CueRef;
    label: string;
    /** 1-based. */
    line: number;
}

/** The literal cues of song script `text`, the first on each line. */
export function previewableCues(text: string): PreviewableCue[] {
    const byLine = new Map<number, PreviewableCue>();
    for (const songRef of readSongScript(text).refs) {
        const ref = writtenCue(songRef);
        if (ref !== null && !byLine.has(songRef.line)) {
            byLine.set(songRef.line, {
                label: cueLabel(ref),
                line: songRef.line,
                ref,
            });
        }
    }
    return [...byLine.values()];
}

/** The reduced-motion query, or null where the window cannot ask it. */
const reducedMotionQuery = (): MediaQueryList | null =>
    typeof window.matchMedia === 'function'
        ? window.matchMedia(REDUCED_MOTION)
        : null;

/** A thin meter along the bottom of the line that sounds, filled as far as the bar is. */
class ProgressMeter implements editor.IContentWidget {
    readonly allowEditorOverflow = false;
    readonly suppressMouseDown = true;
    private readonly node = document.createElement('div');
    private readonly fill = document.createElement('div');
    line = 1;

    constructor(private readonly monaco: Monaco) {
        this.node.className = 'song-progress-meter';
        this.node.setAttribute('aria-hidden', 'true');
        this.fill.className = 'song-progress-fill';
        this.node.append(this.fill);
    }

    getId = () => 'song.progressMeter';

    getDomNode = () => this.node;

    getPosition = (): editor.IContentWidgetPosition => ({
        position: { column: 1, lineNumber: this.line },
        preference: [this.monaco.editor.ContentWidgetPositionPreference.EXACT],
    });

    /** Spans the text area, one line tall. */
    size(ed: editor.IStandaloneCodeEditor): void {
        const { contentWidth, verticalScrollbarWidth } = ed.getLayoutInfo();
        const lineHeight = ed.getOption(
            this.monaco.editor.EditorOption.lineHeight,
        );
        this.node.style.width = `${Math.max(0, contentWidth - verticalScrollbarWidth)}px`;
        this.node.style.height = `${lineHeight}px`;
    }

    setPhase(phase: number): void {
        this.fill.style.transform = `scaleX(${phase})`;
    }
}

/**
 * The song's lines in its script's editor: the line that sounds, washed,
 * with its bar progress at its end and a meter filling across the bar; the
 * line that plays next, marked in the gutter with the bar it starts on; and
 * a gutter button on each literal cue, which previews it. Progress follows
 * the transport poll outside React; under reduced motion only the bar text
 * changes.
 */
export class SongLineMarks {
    private state: SongState | null = null;
    private readonly tracker: SongLineTracker | null;
    private readonly lines: editor.IEditorDecorationsCollection;
    private readonly glyphs: editor.IEditorDecorationsCollection;
    private readonly meter: ProgressMeter;
    private meterShown = false;
    /** Where the run's lines are now: what sounds and what plays next. */
    private active: number | null = null;
    private next: number | null = null;
    /** The decorations last set, so a transport poll that changes no text sets none. */
    private shown = '';
    private cues: PreviewableCue[] = [];
    private rereadTimer: ReturnType<typeof setTimeout> | undefined;
    private readonly subscriptions: IDisposable[];
    private readonly unsubscribeTransport: () => void;
    private readonly reducedMotion = reducedMotionQuery();
    private readonly motionChanged = () => this.render();

    constructor(
        private readonly monaco: Monaco,
        private readonly ed: editor.IStandaloneCodeEditor,
        private readonly preview: (cue: PreviewableCue) => void,
    ) {
        const model = ed.getModel();
        this.tracker = model && new SongLineTracker(model);
        this.lines = ed.createDecorationsCollection([]);
        this.glyphs = ed.createDecorationsCollection([]);
        this.meter = new ProgressMeter(monaco);
        this.subscriptions = [
            ed.onDidChangeModelContent(() => {
                this.place();
                clearTimeout(this.rereadTimer);
                this.rereadTimer = setTimeout(
                    () => this.reread(),
                    REREAD_DEBOUNCE_MS,
                );
            }),
            ed.onMouseDown((event) => {
                const line = event.target.position?.lineNumber;
                const cue =
                    event.target.type ===
                    monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN
                        ? this.cues.find((c) => c.line === line)
                        : undefined;
                if (cue) {
                    this.preview(cue);
                }
            }),
            ed.onDidLayoutChange(() => {
                if (this.meterShown) {
                    this.meter.size(ed);
                }
            }),
        ];
        this.unsubscribeTransport = subscribeTransport(() => this.render());
        this.reducedMotion?.addEventListener('change', this.motionChanged);
        this.reread();
    }

    /** Marks what `state` plays, or nothing for null: a song of another patch, or none. */
    show(state: SongState | null): void {
        this.state = state;
        this.tracker?.follow(state?.runId ?? null, state?.lines ?? []);
        this.place();
    }

    dispose(): void {
        clearTimeout(this.rereadTimer);
        this.unsubscribeTransport();
        this.reducedMotion?.removeEventListener('change', this.motionChanged);
        this.subscriptions.forEach((s) => s.dispose());
        this.showMeter(false);
        this.lines.clear();
        this.glyphs.clear();
        this.tracker?.dispose();
    }

    /** Finds the run's lines in the script as it is now. */
    private place(): void {
        const { state, tracker } = this;
        this.active =
            state?.cue && tracker ? tracker.lineOf(state.cue.line) : null;
        this.next =
            state?.next && tracker ? tracker.lineOf(state.next.line) : null;
        this.shown = '';
        this.render();
    }

    private render(): void {
        const { active, next, state } = this;
        const progress = state && itemProgress(state, getTransportSnapshot());
        const progressLabel = progress ? progressText(progress) : null;
        const nextLabel = state?.next ? nextText(state.next) : null;
        const shown = `${active}\0${progressLabel}\0${next}\0${nextLabel}`;
        if (shown !== this.shown) {
            this.shown = shown;
            this.lines.set([
                ...(active === null
                    ? []
                    : [this.activeLine(active, progressLabel)]),
                ...(next === null ? [] : [this.nextLine(next, nextLabel)]),
            ]);
        }
        const moving =
            active !== null &&
            progress !== null &&
            this.reducedMotion?.matches !== true;
        this.showMeter(moving);
        if (moving) {
            if (this.meter.line !== active) {
                this.meter.line = active;
                this.ed.layoutContentWidget(this.meter);
            }
            this.meter.setPhase(progress.phase);
        }
    }

    private showMeter(shown: boolean): void {
        if (shown === this.meterShown) {
            return;
        }
        this.meterShown = shown;
        if (shown) {
            this.meter.size(this.ed);
            this.ed.addContentWidget(this.meter);
        } else {
            this.ed.removeContentWidget(this.meter);
        }
    }

    private lineRange(line: number) {
        const max = this.ed.getModel()?.getLineMaxColumn(line) ?? 1;
        return new this.monaco.Range(line, 1, line, max);
    }

    private activeLine(
        line: number,
        label: string | null,
    ): editor.IModelDeltaDecoration {
        return {
            options: {
                className: 'song-active-line',
                isWholeLine: true,
                overviewRuler: {
                    color: tokens.color.palette.mauve,
                    position: this.monaco.editor.OverviewRulerLane.Left,
                },
                ...(label === null
                    ? {}
                    : {
                          after: {
                              content: `  ${label}`,
                              inlineClassName: 'song-line-progress',
                          },
                      }),
            },
            range: this.lineRange(line),
        };
    }

    private nextLine(
        line: number,
        label: string | null,
    ): editor.IModelDeltaDecoration {
        return {
            options: {
                linesDecorationsClassName: 'song-next-marker',
                overviewRuler: {
                    color: tokens.color.palette.sky,
                    position: this.monaco.editor.OverviewRulerLane.Left,
                },
                ...(label === null
                    ? {}
                    : {
                          after: {
                              content: `  ${label}`,
                              inlineClassName: 'song-line-next',
                          },
                      }),
            },
            range: this.lineRange(line),
        };
    }

    /** Re-reads the literal cues the gutter offers to preview. */
    private reread(): void {
        const model = this.ed.getModel();
        this.cues = model ? previewableCues(model.getValue()) : [];
        this.glyphs.set(
            this.cues.map(({ line }) => ({
                options: {
                    glyphMarginClassName: 'song-preview-glyph',
                    glyphMarginHoverMessage: { value: PREVIEW_HOVER },
                },
                range: new this.monaco.Range(line, 1, line, 1),
            })),
        );
    }
}
