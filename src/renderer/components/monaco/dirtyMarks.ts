import type { editor } from 'monaco-editor';
import { tokens } from '../../design/tokens';
import { classNames } from '../ui/classNames';
import type { Monaco } from '../../hooks/useCustomMonaco';
import type { DirtyHighlight, DirtyHighlightGroup } from './dirtyHighlights';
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

/** The decoration of `highlight`, whose ghost is left out if it has its own line. */
function decorationOf(
    { editor: { InjectedTextCursorStops, ...ed } }: Monaco,
    highlight: DirtyHighlight,
): editor.IModelDeltaDecoration {
    const { afterLine, group, hover, isRemoved, range } = highlight;
    const ghost = afterLine === null ? highlight.ghost : null;
    return {
        options: {
            hoverMessage: { value: hover },
            overviewRuler: {
                color: RULER_COLORS[group],
                position: ed.OverviewRulerLane.Left,
            },
            // Typing at the end of an edit stays before its ghost.
            stickiness:
                ghost === null || isRemoved
                    ? ed.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
                    : ed.TrackedRangeStickiness.GrowsOnlyWhenTypingAfter,
            ...(isRemoved
                ? { showIfCollapsed: true }
                : { className: codeClass(highlight) }),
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
    const zones = createRemovedSlotZones(ed);
    return {
        clear: () => {
            decorations.clear();
            zones.show([]);
        },
        /** Forgets the marks of a model that is gone, as the editor does. */
        reset: zones.reset,
        show: (highlights: readonly DirtyHighlight[]) => {
            zones.show(
                highlights.filter(({ afterLine }) => afterLine !== null),
            );
            decorations.set(
                highlights.map((highlight) => decorationOf(monaco, highlight)),
            );
        },
    };
}
