import React from 'react';
import { playingSteps, playingStruct } from '../../shared/grid/model';
import { GRID_COLS, GRID_ROWS } from '../../shared/grid/layout';
import { GridApp } from '../../shared/grid/ui/GridApp';
import { createGridRoot } from '../../shared/grid/ui/renderer';
import {
    buttonLabels,
    GRID_DIAGRAMS,
    type GridDiagramName,
    type GridDiagramSpec,
} from '../docs/guide/gridDiagrams';

const CELL = 22;
const GAP = 4;
const PAD = 10;
const LABELS = 70;

/** The levels a grid lights for `spec`, once its keys are pressed. */
function diagramLevels(spec: GridDiagramSpec): Uint8Array {
    const root = createGridRoot();
    const render = () =>
        root.render(
            <GridApp
                flashing={{ lanes: new Set(), tabs: new Set() }}
                onGesture={() => {}}
                onSelect={() => {}}
                playing={spec.tabs.map((tab, i) =>
                    playingSteps(tab, spec.positions[i] ?? null),
                )}
                selected={spec.selected}
                structPlaying={playingStruct(
                    spec.tabs[spec.selected],
                    spec.positions[spec.selected] ?? null,
                )}
                tabs={spec.tabs}
            />,
        );
    render();
    for (const [x, y] of spec.taps ?? []) {
        root.key(x, y, true);
        root.key(x, y, false);
    }
    for (const [x, y] of spec.holds ?? []) {
        root.key(x, y, true);
    }
    const levels = root.levels();
    root.unmount();
    return levels;
}

// Rendered once, outside any React DOM render, as the grid's renderer is a
// renderer of its own.
const LEVELS = Object.fromEntries(
    Object.entries(GRID_DIAGRAMS).map(([name, spec]) => [
        name,
        diagramLevels(spec),
    ]),
) as Record<GridDiagramName, Uint8Array>;

/** The guide's `<GridDiagram name="…" />`: a monome grid lit as the app
 *  lights it, with its buttons and rows labelled. */
export const GridDiagram: React.FC<{ name: GridDiagramName }> = ({ name }) => {
    const spec = GRID_DIAGRAMS[name];
    const [cols, rows] = [GRID_COLS, GRID_ROWS];
    const levels = LEVELS[name];
    const labels = buttonLabels();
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
                    const label = level > 0 ? labels.get(i) : undefined;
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
