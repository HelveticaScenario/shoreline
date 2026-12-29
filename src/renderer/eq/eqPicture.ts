/** What the performance view shows of an EQ panel: its graph, and every
 *  section's values in place of the toolbar. */
import { tokens } from '../design';
import type { BlockPicture } from '../performance/inlineBlocks';
import { paintText } from '../performance/paintText';
import { makeScratch, paintEq } from './eqCanvas';
import { makeGeometry, sectionColor } from './eqGeometry';
import { laneLabel, TYPE_LABELS } from './eqLabels';
import { formatGain, formatHz, formatQ, typeHasGain } from './eqMath';
import { EQ_GRAPH_HEIGHT } from './EqPanel';
import type { EqSectionView } from './eqPanelModel';
import { type PanelRuntime, shownSections } from './eqPanelRuntime';

const READOUT_WIDTH = 276;
const READOUT_HEIGHT = 16;
const READOUTS_PADDING = 6;
/** Where each value starts in a section's readout. */
const COLUMNS = { freq: 104, gain: 172, index: 8, q: 230, type: 22 };

const columnsIn = (width: number) => Math.floor(width / READOUT_WIDTH);

/** Writes section `index`'s values, and under each the code's own (`ghost`)
 *  where that differs from what plays. */
function paintSection(
    ctx: CanvasRenderingContext2D,
    section: EqSectionView,
    ghost: EqSectionView | null,
    index: number,
    x: number,
    midY: number,
): void {
    const { accent, text } = tokens.color;
    paintText(ctx, String(index + 1), x + COLUMNS.index, midY, {
        bold: true,
        color: sectionColor(index),
    });
    paintText(ctx, TYPE_LABELS[section.type], x + COLUMNS.type, midY, {
        color: text.secondary,
    });
    const ghostY = midY + READOUT_HEIGHT;
    const code = (shown: string, at: number) =>
        paintText(ctx, shown, x + at, ghostY, { color: text.tertiary });
    if (ghost) {
        code('⇢', COLUMNS.index);
        if (ghost.type !== section.type) {
            code(TYPE_LABELS[ghost.type], COLUMNS.type);
        }
    }
    const value = (
        plays: number | null,
        inCode: number | null | undefined,
        format: (v: number) => string,
        at: number,
        driven: boolean,
    ) => {
        // A value that follows a signal wears the accent.
        const color = driven ? accent.primary : text.primary;
        const shown = plays === null ? '—' : format(plays);
        paintText(ctx, shown, x + at, midY, { color });
        if (!driven && typeof inCode === 'number' && inCode !== plays) {
            code(format(inCode), at);
        }
    };
    const { driven, freqHz, gainDb, q, type } = section;
    value(freqHz, ghost?.freqHz, formatHz, COLUMNS.freq, driven.freq);
    if (typeHasGain(type)) {
        value(gainDb, ghost?.gainDb, formatGain, COLUMNS.gain, driven.gain);
    }
    value(q, ghost?.q, formatQ, COLUMNS.q, driven.q);
}

export function eqPicture(
    panel: PanelRuntime,
    sampleRate: number,
): BlockPicture {
    const { ghosts, laneLists, sections } = shownSections(panel);
    const rowHeight = ghosts.some(Boolean)
        ? 2 * READOUT_HEIGHT
        : READOUT_HEIGHT;
    return {
        height: (width) =>
            EQ_GRAPH_HEIGHT +
            READOUTS_PADDING +
            Math.ceil(sections.length / columnsIn(width)) * rowHeight,
        paint: (ctx, width) => {
            const geometry = makeGeometry(width, EQ_GRAPH_HEIGHT, sampleRate);
            paintEq(ctx, geometry, makeScratch(geometry), {
                adaptiveQ: panel.params.adaptiveQ === true,
                background: laneLists?.filter((_, i) => i !== panel.lane) ?? [],
                hovered: null,
                sampleRate,
                sections: sections.map((view, i) => ({
                    ghost: ghosts[i],
                    view,
                })),
                selected: null,
                spectrum: panel.spectrum,
            });
            if (laneLists) {
                const label = laneLabel(panel.lane, laneLists.length);
                paintText(ctx, `lane ${label}`, geometry.right - 6, 16, {
                    align: 'right',
                    color: tokens.color.text.secondary,
                });
            }
            const columns = columnsIn(width);
            sections.forEach((section, i) => {
                paintSection(
                    ctx,
                    section,
                    ghosts[i],
                    i,
                    (i % columns) * READOUT_WIDTH,
                    EQ_GRAPH_HEIGHT +
                        Math.floor(i / columns) * rowHeight +
                        READOUT_HEIGHT / 2,
                );
            });
        },
    };
}
