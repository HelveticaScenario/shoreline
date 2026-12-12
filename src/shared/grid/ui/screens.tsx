/**
 * The screens the grid shows over the whole grid while their button is held.
 */
import { useRef } from 'react';

import type { GridGesture } from '../gestures';
import {
    GRID_COLS,
    KEY_MODE_KEYS,
    KEY_OCTAVES,
    MAX_TABS,
    octaveKey,
    rootKey,
    SCALE_ROW,
    SPEED_ROWS,
    SPEEDS,
} from '../layout';
import { laneSpeed, type GridTab } from '../model';
import { GRID_SCALES, inScale } from '../scales';
import type { CellKind } from './cells';
import { Key, type KeyPress } from './renderer';
import { Steps, type Playing } from './TabView';

/** The tab screen: a key for each `$grid`, from the top left. */
export function TabScreen({
    tabs,
    selected,
    flashing,
    onSelect,
}: {
    tabs: GridTab[];
    selected: number;
    flashing: ReadonlySet<number>;
    onSelect: (index: number) => void;
}) {
    return tabs.slice(0, MAX_TABS).map((_, t) => (
        <Key
            key={t}
            lit={
                t === selected
                    ? 'tabSelected'
                    : flashing.has(t)
                      ? 'flash'
                      : 'tab'
            }
            onPress={({ down }) => {
                if (down) onSelect(t);
            }}
            x={t % GRID_COLS}
            y={Math.floor(t / GRID_COLS)}
        />
    ));
}

/** The scale screen: the twelve roots as a keyboard, the root's octave, In
 *  key and Chromatic, and the scales, the tab's own lit. The keyboard lights
 *  the key's root brightest and its other notes over the rest. */
export function ScaleScreen({
    tab: { inKey, key },
    onGesture,
}: {
    tab: GridTab;
    onGesture: (gesture: GridGesture) => void;
}) {
    const option = optionKey(onGesture);
    return (
        <>
            {Array.from({ length: 12 }, (_, root) =>
                option(
                    `root${root}`,
                    ...rootKey(root),
                    root === key.root,
                    { root, type: 'key' },
                    inScale(key, root) ? 'keyInScale' : 'option',
                ),
            )}
            {KEY_OCTAVES.map((octave) =>
                option(
                    `octave${octave}`,
                    ...octaveKey(octave),
                    octave === (key.octave ?? 4),
                    { octave, type: 'key' },
                ),
            )}
            {option('inKey', ...KEY_MODE_KEYS.inKey, inKey, {
                inKey: true,
                type: 'key',
            })}
            {option('chromatic', ...KEY_MODE_KEYS.chromatic, !inKey, {
                inKey: false,
                type: 'key',
            })}
            {GRID_SCALES.map((scale, i) =>
                option(
                    scale,
                    i % GRID_COLS,
                    SCALE_ROW + Math.floor(i / GRID_COLS),
                    sameScale(scale, key.scale),
                    { scale, type: 'key' },
                ),
            )}
        </>
    );
}

/** Whether scale names `a` and `b` are the same, as the engine reads them. */
function sameScale(a: string, b: string): boolean {
    const words = (name: string) => name.trim().toLowerCase().split(/\s+/);
    return words(a).join(' ') === words(b).join(' ');
}

/** A key that sends `gesture` when pressed, lit `optionOn` while `on`. */
function optionKey(onGesture: (gesture: GridGesture) => void) {
    return (
        id: string,
        x: number,
        y: number,
        on: boolean,
        gesture: GridGesture,
        off: CellKind = 'option',
    ) => (
        <Key
            key={id}
            lit={on ? 'optionOn' : off}
            onPress={({ down }) => {
                if (down) onGesture(gesture);
            }}
            x={x}
            y={y}
        />
    );
}

/**
 * The struct screen: the struct's steps where the tab's steps sit, its `x`
 * steps lit as hits. A tapped step turns on or off; shift and a step sets
 * the struct's length.
 */
export function StructScreen({
    tab,
    playing,
    shift,
    onGesture,
}: {
    tab: GridTab;
    playing: Playing | undefined;
    shift: boolean;
    onGesture: (gesture: GridGesture) => void;
}) {
    /** The steps that set a length when pressed. */
    const acted = useRef(new Set<number>());
    const struct = tab.struct;
    if (!struct) return null;
    const press = (step: number, { down, tap }: KeyPress) => {
        if (down && shift) {
            onGesture({ length: step + 1, struct: true, type: 'length' });
            acted.current.add(step);
        } else if (!down && !acted.current.delete(step) && tap) {
            onGesture({
                loop: playing?.loop ?? 0,
                step,
                struct: true,
                type: 'toggle',
            });
        }
    };
    return (
        <Steps
            ghosts={struct.ghosts}
            onPress={press}
            playing={playing}
            stepsPerCycle={struct.stepsPerCycle}
            voice={struct.steps}
        />
    );
}

/** The speed screen: the steps per cycle the steps play on its first row,
 *  and, in note mode, the struct's on its second. */
export function SpeedScreen({
    tab,
    lane,
    shift,
    onGesture,
}: {
    tab: GridTab;
    /** Kit mode: the lane whose speed the steps row shows and sets; with
     *  shift held, it sets every lane's. */
    lane: number;
    shift: boolean;
    onGesture: (gesture: GridGesture) => void;
}) {
    const option = optionKey(onGesture);
    const kitLane = tab.mode === 'kit' && !shift ? { lane } : {};
    const row = (
        name: keyof typeof SPEED_ROWS,
        current: number,
        struct: boolean,
    ) =>
        SPEEDS.map((stepsPerCycle, x) =>
            option(
                `${name}${stepsPerCycle}`,
                x,
                SPEED_ROWS[name],
                stepsPerCycle === current,
                struct
                    ? { stepsPerCycle, struct, type: 'speed' }
                    : { ...kitLane, stepsPerCycle, type: 'speed' },
            ),
        );
    return (
        <>
            {row(
                'steps',
                tab.mode === 'kit' ? laneSpeed(tab, lane) : tab.stepsPerCycle,
                false,
            )}
            {tab.struct && row('struct', tab.struct.stepsPerCycle, true)}
        </>
    );
}
