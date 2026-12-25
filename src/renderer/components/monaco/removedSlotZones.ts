import type { editor } from 'monaco-editor';
import type { DirtyHighlight } from './dirtyHighlights';

/** Puts them below the panels and scopes of the line they come after. */
const LAST = 100_000;

interface RemovedLine extends Pick<
    DirtyHighlight,
    'afterLine' | 'ghost' | 'title'
> {
    className: string;
}

function zoneDom(
    ed: editor.IStandaloneCodeEditor,
    { className, ghost, title }: RemovedLine,
): HTMLElement {
    const line = document.createElement('div');
    line.className = 'shoreline-removed-line';
    ed.applyFontInfo(line);
    const code = document.createElement('span');
    code.className = className;
    code.textContent = ghost;
    code.title = title;
    line.append(code);
    return line;
}

/**
 * Shows statements that play and are not in the text, each on a line of its
 * own that is not part of the text either.
 */
export function createRemovedSlotZones(ed: editor.IStandaloneCodeEditor) {
    let ids: string[] = [];
    let shown = '[]';

    /**
     * Shows `lines` in place of those before. Line `heldLine` stays where it is
     * on the screen while it is in view, as far as the editor can scroll: at
     * its very top, a line that goes from above still moves it up.
     */
    const show = (lines: readonly RemovedLine[], heldLine: number | null) => {
        if (lines.length === 0 && ids.length === 0) {
            return;
        }
        const inView = ed.getVisibleRanges();
        const isHeld =
            heldLine !== null &&
            inView.some(
                ({ endLineNumber, startLineNumber }) =>
                    startLineNumber <= heldLine && heldLine <= endLineNumber,
            );
        // Without it the first line in view stays, unless nothing is above that.
        const fixed = isHeld ? heldLine : (inView[0]?.startLineNumber ?? 1);
        const top = ed.getScrollTop();
        const before = ed.getTopForLineNumber(fixed);
        const key = JSON.stringify(lines);
        ed.changeViewZones((accessor) => {
            if (key === shown) {
                // Edits to the lines around them can have moved them.
                ids.forEach((id) => accessor.layoutZone(id));
                return;
            }
            ids.forEach((id) => accessor.removeZone(id));
            ids = lines.map((line, i) =>
                accessor.addZone({
                    afterLineNumber: line.afterLine ?? 0,
                    domNode: zoneDom(ed, line),
                    heightInLines: 1,
                    ordinal: LAST + i,
                }),
            );
        });
        shown = key;
        const moved = ed.getTopForLineNumber(fixed) - before;
        if (moved !== 0 && (isHeld || top > 0)) {
            ed.setScrollTop(top + moved);
        }
    };

    return {
        /** Forgets the lines of a model that is gone, as the editor does. */
        reset: () => {
            ids = [];
            shown = '[]';
        },
        show,
    };
}
