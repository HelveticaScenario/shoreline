import type { editor } from 'monaco-editor';
import type { DirtyHighlight } from './dirtyHighlights';

/** Puts them below the panels and scopes of the line they come after. */
const LAST = 100_000;

type RemovedLine = Pick<
    DirtyHighlight,
    'afterLine' | 'ghost' | 'group' | 'title'
>;

function zoneDom(
    ed: editor.IStandaloneCodeEditor,
    { ghost, group, title }: RemovedLine,
): HTMLElement {
    const line = document.createElement('div');
    line.className = 'shoreline-removed-line';
    ed.applyFontInfo(line);
    const code = document.createElement('span');
    code.className = `shoreline-playing-ghost shoreline-playing-ghost--${group} shoreline-playing-ghost--removed`;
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

    const show = (removed: readonly RemovedLine[]) => {
        const lines = removed.map(({ afterLine, ghost, group, title }) => ({
            afterLine,
            ghost,
            group,
            title,
        }));
        const key = JSON.stringify(lines);
        if (key === shown) {
            return;
        }
        shown = key;
        // What is on screen stays where it is when lines above it come or go.
        const top = ed.getScrollTop();
        const first = ed.getVisibleRanges()[0]?.startLineNumber ?? 1;
        const before = ed.getTopForLineNumber(first);
        ed.changeViewZones((accessor) => {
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
        const moved = ed.getTopForLineNumber(first) - before;
        if (top > 0 && moved !== 0) {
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
