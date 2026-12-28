import type { editor, Range } from 'monaco-editor';
import { tokens } from '../../design/tokens';
import { classNames } from '../ui/classNames';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { DirtyHighlight, DirtyHighlightGroup } from './dirtyHighlights';
import type { PlacedMark } from './keptMarks';
import { createRemovedSlotZones } from './removedSlotZones';
import './slotDiffHighlights.css';

const RULER_COLORS: Record<DirtyHighlightGroup, string> = {
    orphaned: tokens.color.session.orphaned,
    other: tokens.color.session.warning,
    self: tokens.color.session.accent,
    unclaimed: tokens.color.text.secondary,
};

/** Whether one outline goes around the code and its ghost, as on one line it can. */
const isJoined = ({ ghost, range }: DirtyHighlight): boolean =>
    ghost !== null && range.startLineNumber === range.endLineNumber;

const outlineClasses = ({ group }: DirtyHighlight) => [
    'shoreline-dirty-span',
    `shoreline-dirty-span--${group}`,
];

function codeClass(highlight: DirtyHighlight): string {
    return classNames(
        ...outlineClasses(highlight),
        isJoined(highlight) && 'shoreline-dirty-span--joined',
    );
}

function ghostClass(highlight: DirtyHighlight): string {
    const { group, isRemoved } = highlight;
    return classNames(
        'shoreline-playing-ghost',
        `shoreline-playing-ghost--${group}`,
        ...(isRemoved
            ? ['shoreline-playing-ghost--removed']
            : [
                  'shoreline-playing-ghost--replaced',
                  ...outlineClasses(highlight),
                  isJoined(highlight) && 'shoreline-playing-ghost--joined',
              ]),
    );
}

/**
 * The decoration of `highlight`, whose ghost is left out if it has its own line
 * or `showGhosts` is false.
 */
function decorationOf(
    { editor: { InjectedTextCursorStops, ...ed } }: Monaco,
    highlight: DirtyHighlight,
    showGhosts: boolean,
): editor.IModelDeltaDecoration {
    const { afterLine, group, hover, isRemoved, range } = highlight;
    const playing = afterLine === null ? highlight.ghost : null;
    const ghost = showGhosts ? playing : null;
    return {
        options: {
            hoverMessage: { value: hover },
            overviewRuler: {
                color: RULER_COLORS[group],
                position: ed.OverviewRulerLane.Left,
            },
            // Typing at the end of an edit is part of it, and stays before its ghost.
            stickiness:
                playing === null || isRemoved
                    ? ed.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
                    : ed.TrackedRangeStickiness.GrowsOnlyWhenTypingAfter,
            ...(isRemoved
                ? { showIfCollapsed: true }
                : { className: codeClass({ ...highlight, ghost }) }),
            ...(ghost !== null && {
                after: {
                    // A space rather than padding, which would shift the caret.
                    content: isRemoved ? ghost : ` ← ${ghost}`,
                    cursorStops: InjectedTextCursorStops.Left,
                    inlineClassName: ghostClass(highlight),
                    inlineClassNameAffectsLetterSpacing: true,
                },
            }),
        },
        range,
    };
}

/** Monaco has `collapseOnReplaceEdit`, and leaves it out of its public types. */
type TrackedOptions = editor.IModelDecorationOptions & {
    collapseOnReplaceEdit: boolean;
};

/**
 * Draws highlights in `ed`: an outline around the code of each, then a ghost
 * of the code it stands for, struck through where nothing replaces that. A
 * statement that is gone from the text has a line of its own.
 */
export function createDirtyMarks(
    ed: editor.IStandaloneCodeEditor,
    monaco: Monaco,
) {
    const decorations = ed.createDecorationsCollection([]);
    /** The statement of each highlight, empty once an edit replaces it whole. */
    const statements = ed.createDecorationsCollection([]);
    const statementOptions: TrackedOptions = {
        collapseOnReplaceEdit: true,
        stickiness:
            monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
    };
    const zones = createRemovedSlotZones(ed);
    let shown: readonly DirtyHighlight[] = [];

    /**
     * Shows `highlights` in place of those before. Line `heldLine` of the text
     * stays where it is on the screen, if it is in view. Without `showGhosts`
     * only the outlines are drawn.
     */
    const show = (
        highlights: readonly DirtyHighlight[],
        heldLine: number | null = null,
        showGhosts = true,
    ) => {
        shown = highlights;
        zones.show(
            shown
                .filter(({ afterLine }) => showGhosts && afterLine !== null)
                .map((highlight) => ({
                    afterLine: highlight.afterLine,
                    className: ghostClass(highlight),
                    ghost: highlight.ghost,
                    title: highlight.title,
                })),
            heldLine,
        );
        decorations.set(
            shown.map((each) => decorationOf(monaco, each, showGhosts)),
        );
        statements.set(
            shown.map(({ range, statement }) => ({
                options: statementOptions,
                range: statement?.range ?? range,
            })),
        );
    };

    return {
        clear: () => show([]),
        /** The marks in the statements of the text, as edits have moved them. */
        placed: () => {
            const model = ed.getModel();
            const spanOf = (range: Range | null) =>
                model &&
                range && {
                    end: model.getOffsetAt(range.getEndPosition()),
                    start: model.getOffsetAt(range.getStartPosition()),
                };
            return shown.flatMap(
                ({ facetId, slotId, statement }, i): PlacedMark[] => {
                    const span = spanOf(decorations.getRange(i));
                    const its = spanOf(statements.getRange(i));
                    if (!statement || !span || !its || its.start === its.end) {
                        return [];
                    }
                    const { code } = statement;
                    return [
                        {
                            facetId,
                            slotId,
                            span,
                            statement: { code, span: its },
                        },
                    ];
                },
            );
        },
        /** How many lines are above each statement on a line of its own, by id. */
        removedLines: () => {
            const lines = new Map<string, number>();
            shown.forEach(({ afterLine, slotId }, i) => {
                const range = decorations.getRange(i);
                if (afterLine !== null && range) {
                    lines.set(
                        slotId,
                        afterLine === 0 ? 0 : range.startLineNumber,
                    );
                }
            });
            return lines;
        },
        /** Forgets the marks of a model that is gone, as the editor does. */
        reset: zones.reset,
        show,
    };
}
