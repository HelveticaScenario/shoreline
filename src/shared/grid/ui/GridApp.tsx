/**
 * The whole grid: the selected tab's steps and pads and the buttons, or,
 * while a screen's button is held, its screen over the grid: the last one
 * pressed of those held.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { GridGesture, LiveNote } from '../gestures';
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
    /** A pad pressed or let go while live is on. */
    onLive?: (note: LiveNote) => void;
    onSelect: (index: number) => void;
}

export function GridApp({
    tabs,
    selected,
    playing,
    structPlaying = null,
    flashing,
    onGesture,
    onLive,
    onSelect,
}: GridAppProps) {
    /** The screens whose buttons are down, in the order pressed. */
    const [held, setHeld] = useState<Screen[]>([]);
    const screen = held.at(-1) ?? null;
    const [shift, setShift] = useState(false);
    const [live, setLive] = useState(false);
    /** The notes sounding live, by the pad that holds each. A pad lets go of
     *  the note it started, whatever it plays by the time it is let go. */
    const sounding = useRef(new Map<string, LiveNote>());
    const sendLive = useRef(onLive);
    useEffect(() => {
        sendLive.current = onLive;
    });
    const stopAll = useCallback(() => {
        for (const note of sounding.current.values()) {
            sendLive.current?.({ ...note, on: false });
        }
        sounding.current.clear();
    }, []);
    useEffect(() => stopAll, [stopAll]);
    // A screen hides the pads, so none can be let go while it shows.
    useEffect(() => {
        if (screen !== null) stopAll();
    }, [screen, stopAll]);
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
    const playLive =
        live && tab
            ? (pad: string, key: number, down: boolean) => {
                  const started = sounding.current.get(pad);
                  if (started) {
                      sounding.current.delete(pad);
                      onLive?.({ ...started, on: false });
                  }
                  if (!down) return;
                  const note = { id: tab.id, key, kit: !isNote, on: true };
                  sounding.current.set(pad, note);
                  onLive?.(note);
              }
            : undefined;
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
            <SpeedScreen
                lane={tabChoices.lane}
                onGesture={onGesture}
                shift={shift}
                tab={tab}
            />
        ) : (
            <TabView
                choices={tabChoices}
                choose={choose}
                flashing={flashing.lanes}
                key={tab.id}
                onGesture={onGesture}
                onLive={playLive}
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
            {buttons && (
                <Key
                    key="live"
                    lit={live ? 'buttonOn' : 'button'}
                    onPress={({ down }) => {
                        if (!down) return;
                        if (live) stopAll();
                        setLive(!live);
                    }}
                    x={BUTTONS.live[0]}
                    y={BUTTONS.live[1]}
                />
            )}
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
