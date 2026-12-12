import type { GridGesture, LiveNote } from '../../gestures';
import { BUTTONS, GRID_COLS, stepKey, type GridButton } from '../../layout';
import type { GridTab } from '../../model';
import { GridApp, type GridAppProps } from '../GridApp';
import { createGridRoot } from '../renderer';

/** A grid playing `tabs` through `GridApp`, over a host that records what
 *  it asks for. */
export function gridHarness(
    tabs: GridTab[],
    {
        selected: initial = 0,
        playing = [],
        structPlaying,
        flashing = { lanes: new Set(), tabs: new Set() },
    }: Partial<
        Pick<
            GridAppProps,
            'selected' | 'playing' | 'structPlaying' | 'flashing'
        >
    > = {},
) {
    const gestures: GridGesture[] = [];
    const lives: LiveNote[] = [];
    let selected = initial;
    let now = 0;
    const root = createGridRoot(() => now);
    const render = () =>
        root.render(
            <GridApp
                flashing={flashing}
                onGesture={(g) => gestures.push(g)}
                onLive={(note) => lives.push(note)}
                onSelect={(index) => {
                    selected = index;
                }}
                playing={playing}
                selected={selected}
                structPlaying={structPlaying}
                tabs={tabs}
            />,
        );
    render();
    const key = (x: number, y: number, down: boolean) => {
        root.key(x, y, down);
        render();
    };
    const press = (x: number, y: number) => key(x, y, true);
    const release = (x: number, y: number) => key(x, y, false);
    const button = (name: GridButton, down: boolean) =>
        key(...BUTTONS[name], down);
    const cell = (x: number, y: number) => root.cells()[y * GRID_COLS + x];
    return {
        at: (x: number, y: number) => cell(x, y).kind,
        button,
        cell,
        gestures,
        levels: () => root.levels(),
        lives,
        /** The note pad at column `col`, row `row` from the bottom. */
        pad: (col: number, row: number): [number, number] => [col, 7 - row],
        press,
        release,
        root,
        selected: () => selected,
        step: (i: number) => stepKey(i),
        tap: (x: number, y: number) => {
            press(x, y);
            release(x, y);
        },
        tapButton: (name: GridButton) => {
            button(name, true);
            button(name, false);
        },
        wait: (ms: number) => {
            now += ms;
        },
    };
}
