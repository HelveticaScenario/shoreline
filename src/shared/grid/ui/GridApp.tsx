/**
 * The whole grid: the selected tab's steps and pads and the buttons, or,
 * while the tab or scale button is held, its screen over the grid.
 */
import { useState } from 'react';

import type { GridGesture } from '../gestures';
import {
    BUTTONS,
    GRID_COLS,
    KEY_MODE_KEYS,
    KEY_OCTAVES,
    MAX_TABS,
    octaveKey,
    rootKey,
    SCALE_ROW,
    type GridButton,
} from '../layout';
import type { GridTab } from '../model';
import { movedPads } from '../pads';
import { GRID_SCALES, inScale } from '../scales';
import type { CellKind } from './cells';
import { Key, type KeyPress } from './renderer';
import {
    defaultChoices,
    TabView,
    type Playing,
    type TabChoices,
} from './TabView';

/** A screen shown while its button is held. */
type Screen = 'tabs' | 'scale';

export interface GridAppProps {
    tabs: GridTab[];
    selected: number;
    /** Per tab, per lane. */
    playing: Playing[][];
    /** Tabs, and lanes of the selected tab, that started a step just now. */
    flashing: { tabs: ReadonlySet<number>; lanes: ReadonlySet<number> };
    onGesture: (gesture: GridGesture) => void;
    onSelect: (index: number) => void;
}

export function GridApp({
    tabs,
    selected,
    playing,
    flashing,
    onGesture,
    onSelect,
}: GridAppProps) {
    const [screen, setScreen] = useState<Screen | null>(null);
    const [shift, setShift] = useState(false);
    const [choices, setChoices] = useState<ReadonlyMap<string, TabChoices>>(
        new Map(),
    );
    const tab = tabs[selected];
    const tabChoices = tab && (choices.get(tab.id) ?? defaultChoices(tab));
    const choose = (change: Partial<TabChoices>) => {
        if (!tab) return;
        setChoices((all) =>
            new Map(all).set(tab.id, {
                ...(all.get(tab.id) ?? defaultChoices(tab)),
                ...change,
            }),
        );
    };
    /** Holding `button` shows its screen until it is let go. */
    const hold =
        (button: Screen) =>
        ({ down }: KeyPress) =>
            setScreen((shown) =>
                down ? button : shown === button ? null : shown,
            );

    const button = (
        name: GridButton,
        on: boolean,
        onPress: (press: KeyPress) => void,
    ) => (
        <Key
            key={name}
            lit={on ? 'buttonOn' : 'button'}
            onPress={onPress}
            x={BUTTONS[name][0]}
            y={BUTTONS[name][1]}
        />
    );

    const isNote = tab?.mode === 'note';
    const shown =
        screen === 'tabs' ? (
            <TabScreen
                flashing={flashing.tabs}
                onSelect={onSelect}
                selected={selected}
                tabs={tabs}
            />
        ) : !tab || !tabChoices ? null : screen === 'scale' && isNote ? (
            <ScaleScreen onGesture={onGesture} tab={tab} />
        ) : (
            <TabView
                choices={tabChoices}
                choose={choose}
                flashing={flashing.lanes}
                key={tab.id}
                onGesture={onGesture}
                playing={playing[selected] ?? []}
                shift={shift}
                tab={tab}
            />
        );
    // The buttons keep their places among the children whatever is shown,
    // so a button held stays the key that hears it let go.
    const buttons = screen !== 'tabs' && tab && tabChoices;
    return (
        <>
            {shown}
            {tabs.length > 0 &&
                button('tabs', screen === 'tabs', (press) => {
                    if (press.down) setShift(false);
                    hold('tabs')(press);
                })}
            {buttons && button('shift', shift, ({ down }) => setShift(down))}
            {buttons &&
                isNote &&
                button('scale', screen === 'scale', hold('scale'))}
            {buttons &&
                isNote &&
                screen === null &&
                (['octaveUp', 'octaveDown'] as const).map((name) => {
                    const by = name === 'octaveUp' ? 1 : -1;
                    const moved = movedPads(tab, tabChoices, by, shift);
                    return (
                        moved &&
                        button(name, false, ({ down }) => {
                            if (down) choose(moved);
                        })
                    );
                })}
        </>
    );
}

/** The tab screen: a key for each `$grid`, from the top left. */
function TabScreen({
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
function ScaleScreen({
    tab: { inKey, key },
    onGesture,
}: {
    tab: GridTab;
    onGesture: (gesture: GridGesture) => void;
}) {
    const option = (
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
