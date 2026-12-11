import React from 'react';
import { playingSteps } from '../../shared/grid/model';
import { gridLayout } from '../../shared/grid/layout';
import { frameLevels, renderFrame } from '../../shared/grid/render';
import {
    controlLabels,
    GRID_DIAGRAMS,
    type GridDiagramName,
} from '../docs/guide/gridDiagrams';

const CELL = 22;
const GAP = 4;
const PAD = 10;
const LABELS = 70;

/** The guide's `<GridDiagram name="…" />`: a monome grid lit as the app
 *  lights it, with its rows labelled. */
export const GridDiagram: React.FC<{ name: GridDiagramName }> = ({ name }) => {
    const spec = GRID_DIAGRAMS[name];
    const { cols } = spec;
    const { rows } = gridLayout(cols);
    const levels = frameLevels(
        renderFrame({
            cols,
            flashing: { lanes: new Set(), tabs: new Set() },
            playing: spec.tabs.map((tab, i) =>
                playingSteps(tab, spec.positions[i] ?? null),
            ),
            selected: spec.selected,
            tabs: spec.tabs,
            ui: spec.ui,
        }),
    );
    const labels = controlLabels(spec);
    const controlRow = spec.bands.find((b) => b.label === 'controls')?.row;
    const pitch = CELL + GAP;
    const width = PAD * 2 + cols * pitch - GAP + LABELS;
    const height = PAD * 2 + rows * pitch - GAP;
    return (
        <figure className="grid-diagram">
            <svg
                aria-label={spec.caption.replaceAll('`', '')}
                role="img"
                viewBox={`0 0 ${width} ${height}`}
                width={width}
            >
                <rect
                    fill="#1b1b1b"
                    height={height}
                    rx={8}
                    width={width - LABELS + PAD}
                />
                {Array.from(levels, (level, i) => {
                    const x = PAD + (i % cols) * pitch;
                    const y = PAD + Math.floor(i / cols) * pitch;
                    const label =
                        Math.floor(i / cols) === controlRow
                            ? labels[i % cols]
                            : null;
                    return (
                        <g key={i}>
                            <rect
                                fill={`rgb(${level * 15 + 30}, ${level * 13 + 30}, ${level * 6 + 30})`}
                                height={CELL}
                                rx={3}
                                width={CELL}
                                x={x}
                                y={y}
                            />
                            {label && (
                                <text
                                    fill={level > 8 ? '#1b1b1b' : '#bbb'}
                                    fontSize={11}
                                    textAnchor="middle"
                                    x={x + CELL / 2}
                                    y={y + CELL / 2 + 4}
                                >
                                    {label}
                                </text>
                            )}
                        </g>
                    );
                })}
                {spec.bands.map(({ label, row }) => (
                    <text
                        fill="currentColor"
                        fontSize={11}
                        key={label}
                        x={PAD * 2 + cols * pitch}
                        y={PAD + row * pitch + CELL / 2 + 4}
                    >
                        {label}
                    </text>
                ))}
            </svg>
            <figcaption>
                {spec.caption
                    .split('`')
                    .map((part, i) =>
                        i % 2 ? <code key={i}>{part}</code> : part,
                    )}
            </figcaption>
        </figure>
    );
};
