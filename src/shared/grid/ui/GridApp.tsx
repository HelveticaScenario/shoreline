/**
 * The whole grid: the selected tab's steps and pads and the buttons, or,
 * while a screen's button is held, its screen over the grid: the last one
 * pressed of those held.
 */
import { useState } from 'react';

import type { GridGesture } from '../gestures';
import { BUTTONS, type GridButton } from '../layout';
import type { GridTab } from '../model';
import { movedPads } from '../pads';
import { Key, type KeyPress } from './renderer';
import { ScaleScreen, SpeedScreen, StructScreen, TabScreen } from './screens';
import {
    defaultChoices,
    TabView,
    type Playing,
    type TabChoices,
} from './TabView';

/** A screen shown while its button is held. */
type Screen = 'tabs' | 'scale' | 'struct' | 'speed';

export interface GridAppProps {
    tabs: GridTab[];
    selected: number;
    /** Per tab, per lane. */
    playing: Playing[][];
    /** Where the selected tab's struct is playing. */
    structPlaying?: Playing;
    /** Tabs, and lanes of the selected tab, that started a step just now. */
    flashing: { tabs: ReadonlySet<number>; lanes: ReadonlySet<number> };
    onGesture: (gesture: GridGesture) => void;
    onSelect: (index: number) => void;
}

export function GridApp({
    tabs,
    selected,
    playing,
    structPlaying = null,
    flashing,
    onGesture,
    onSelect,
}: GridAppProps) {
    /** The screens whose buttons are down, in the order pressed. */
    const [held, setHeld] = useState<Screen[]>([]);
    const screen = held.at(-1) ?? null;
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
            setHeld((screens) => [
                ...screens.filter((s) => s !== button),
                ...(down ? [button] : []),
            ]);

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
        ) : screen === 'struct' && isNote ? (
            <StructScreen
                onGesture={onGesture}
                playing={structPlaying}
                shift={shift}
                tab={tab}
            />
        ) : screen === 'speed' ? (
            <SpeedScreen onGesture={onGesture} tab={tab} />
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
                button('struct', screen === 'struct', hold('struct'))}
            {buttons && button('speed', screen === 'speed', hold('speed'))}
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
