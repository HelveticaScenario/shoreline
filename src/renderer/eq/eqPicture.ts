/** What the performance view shows of an EQ panel: its graph, and every
 *  section's values in place of the toolbar. */
import { tokens } from '../design';
import type { BlockPicture } from '../performance/inlineBlocks';
import { paintText } from '../performance/paintText';
import { type EqScratch, makeScratch, paintEq } from './eqCanvas';
import { type EqGeometry, SECTION_COLORS, makeGeometry } from './eqGeometry';
import { laneLabel, TYPE_LABELS } from './eqLabels';
import { formatGain, formatHz, typeHasGain } from './eqMath';
import { EQ_GRAPH_HEIGHT } from './EqPanel';
import type { EqSectionView } from './eqPanelModel';
import { type PanelRuntime, shownSections } from './eqPanelRuntime';

const READOUT_WIDTH = 276;
const READOUT_HEIGHT = 16;
const READOUTS_PADDING = 6;
/** Where each value starts in a section's readout. */
const COLUMNS = { freq: 104, gain: 172, index: 8, q: 230, type: 22 };

interface Plot {
    geometry: EqGeometry;
    scratch: EqScratch;
    sampleRate: number;
}

/** Each panel's plot at the width it was last painted. */
const plots = new WeakMap<PanelRuntime, Plot>();

function plotOf(panel: PanelRuntime, width: number, sampleRate: number): Plot {
    const last = plots.get(panel);
    if (last?.geometry.width === width && last.sampleRate === sampleRate) {
        return last;
    }
    const geometry = makeGeometry(width, EQ_GRAPH_HEIGHT, sampleRate);
    const plot = { geometry, sampleRate, scratch: makeScratch(geometry) };
    plots.set(panel, plot);
    return plot;
}

const columnsIn = (width: number) =>
    Math.max(1, Math.floor(width / READOUT_WIDTH));

function paintSection(
    ctx: CanvasRenderingContext2D,
    section: EqSectionView,
    index: number,
    x: number,
    midY: number,
): void {
    const { accent, text } = tokens.color;
    const { driven, freqHz, gainDb, q, type } = section;
    paintText(ctx, String(index + 1), x + COLUMNS.index, midY, {
        bold: true,
        color: SECTION_COLORS[index % SECTION_COLORS.length],
    });
    paintText(ctx, TYPE_LABELS[type], x + COLUMNS.type, midY, {
        color: text.secondary,
    });
    // A value that follows a signal wears the accent.
    const value = (shown: string | null, at: number, follows: boolean) =>
        paintText(ctx, shown ?? '—', x + at, midY, {
            color: follows ? accent.primary : text.primary,
        });
    value(freqHz === null ? null : formatHz(freqHz), COLUMNS.freq, driven.freq);
    if (typeHasGain(type)) {
        value(
            gainDb === null ? null : formatGain(gainDb),
            COLUMNS.gain,
            driven.gain,
        );
    }
    value(q === null ? null : `Q ${q.toFixed(2)}`, COLUMNS.q, driven.q);
}

export function eqPicture(
    panel: PanelRuntime,
    sampleRate: number,
): BlockPicture {
    const { ghosts, laneLists, sections } = shownSections(panel);
    return {
        height: (width) =>
            EQ_GRAPH_HEIGHT +
            READOUTS_PADDING +
            Math.ceil(sections.length / columnsIn(width)) * READOUT_HEIGHT,
        paint: (ctx, width) => {
            const { geometry, scratch } = plotOf(panel, width, sampleRate);
            paintEq(ctx, geometry, scratch, {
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
                    i,
                    (i % columns) * READOUT_WIDTH,
                    EQ_GRAPH_HEIGHT +
                        (Math.floor(i / columns) + 0.5) * READOUT_HEIGHT,
                );
            });
        },
    };
}
