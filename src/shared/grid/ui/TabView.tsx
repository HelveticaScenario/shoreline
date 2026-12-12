/**
 * The selected tab on the grid's left half: its steps on the top four rows,
 * its pads below. Pressing a pad plays nothing: the `$grid` sounds as its
 * steps play, and its pads light as they sound.
 *
 * A key that can be held acts on a tap: let go within `TAP_MS`. A key that
 * did something while it was down does nothing when it comes up.
 *
 * Kit mode: a tapped pad picks the lane the steps edit, and a tapped step
 * turns its hit on or off; holding a pad shows its lane, and a step pressed
 * meanwhile sets that lane's length.
 *
 * Note mode: pads pressed together pick the notes new steps take. A step
 * toggles on a tap, writing those notes; held, it shows its notes on the pads,
 * where a press adds or takes one, and another step pressed meanwhile ties it
 * through to that one, past the last step into the first for an earlier one. Shift and a step sets the sequence's length.
 */
import { useRef, useState } from 'react';

import type { GridGesture } from '../gestures';
import { kitPadKey, MAX_STEPS, notePadKeys, stepKey } from '../layout';
import {
    isOnset,
    laneSpeed,
    stepInLoop,
    type GridStep,
    type GridTab,
} from '../model';
import { noteMidi, noteText, padMidi, type PadOrigin } from '../pads';
import { inScale, isRoot } from '../scales';
import type { CellKind } from './cells';
import { Key, type KeyPress } from './renderer';

/** Where a lane is playing: its step, and how many times it has looped. */
export type Playing = { step: number; loop: number } | null;

/** What the player has chosen on a tab, kept while other tabs are shown. */
export interface TabChoices extends PadOrigin {
    /** Kit mode: the lane the steps edit. */
    lane: number;
    /** Note mode: the notes new steps take, as MIDI notes. */
    notes: number[];
}

/** C3, the chromatic pads' bottom left note until they are moved. */
const DEFAULT_LOW = 48;

export function defaultChoices(tab: GridTab): TabChoices {
    return {
        lane: 0,
        low: DEFAULT_LOW,
        // An octave below the key's root, as the chromatic pads start.
        lowDegree: -tab.key.intervals.length,
        notes: [],
    };
}

export interface TabViewProps {
    tab: GridTab;
    choices: TabChoices;
    choose: (change: Partial<TabChoices>) => void;
    /** Per lane. */
    playing: Playing[];
    /** The lanes that started a step just now. */
    flashing: ReadonlySet<number>;
    shift: boolean;
    onGesture: (gesture: GridGesture) => void;
    /** Sound pad `pad`'s note, or kit lane, from its press until its
     *  release; absent while live is off. */
    onLive?: (pad: string, key: number, down: boolean) => void;
}

export function TabView(props: TabViewProps) {
    return props.tab.mode === 'kit' ? (
        <KitView {...props} />
    ) : (
        <NoteView {...props} />
    );
}

function KitView({
    tab,
    choices,
    choose,
    playing,
    flashing,
    shift,
    onGesture,
    onLive,
}: TabViewProps) {
    /** The lanes whose pads are down, in the order pressed. */
    const [heldLanes, setHeldLanes] = useState<number[]>([]);
    /** The lane the steps show and edit: the pad held, else the chosen. */
    const lane = heldLanes.at(-1) ?? choices.lane;
    /** The steps and pads down that set a length, by `step:i` and `pad:i`. */
    const acted = useRef(new Set<string>());
    const pressStep = (step: number, { down, tap }: KeyPress) => {
        if (down && (heldLanes.length > 0 || shift)) {
            onGesture({ lane, length: step + 1, type: 'length' });
            acted.current.add(`step:${step}`);
            for (const held of heldLanes) acted.current.add(`pad:${held}`);
        } else if (!down && !acted.current.delete(`step:${step}`) && tap) {
            const loop = playing[lane]?.loop ?? 0;
            onGesture({ lane, loop, step, type: 'toggle' });
        }
    };
    const pressPad = (pad: number, { down, tap }: KeyPress) => {
        onLive?.(`${pad}`, pad, down);
        setHeldLanes((held) => [
            ...held.filter((l) => l !== pad),
            ...(down ? [pad] : []),
        ]);
        if (!down && !acted.current.delete(`pad:${pad}`) && tap) {
            choose({ lane: pad });
        }
    };
    return (
        <>
            <Steps
                ghosts={tab.ghosts[lane]}
                onPress={pressStep}
                playing={playing[lane]}
                stepsPerCycle={laneSpeed(tab, lane)}
                voice={tab.voices[lane]}
            />
            {tab.voices.map((voice, pad) => {
                const [x, y] = kitPadKey(pad);
                const lit: CellKind = flashing.has(pad)
                    ? 'padSounding'
                    : pad === lane
                      ? 'padSelected'
                      : voice?.some(isOnset)
                        ? 'drumPadHits'
                        : 'drumPad';
                return (
                    <Key
                        key={pad}
                        lit={lit}
                        onPress={(press) => pressPad(pad, press)}
                        x={x}
                        y={y}
                    />
                );
            })}
        </>
    );
}

function NoteView({
    tab,
    choices,
    choose,
    playing,
    shift,
    onGesture,
    onLive,
}: TabViewProps) {
    /** The step held down, whose notes the pads show and edit. */
    const [held, setHeld] = useState<number | null>(null);
    /** The step held has tied or changed notes, so letting it go does
     *  nothing. */
    const heldActed = useRef(false);
    /** The notes whose pads are down. */
    const heldNotes = useRef(new Set<number>());
    const loop = playing[0]?.loop ?? 0;
    const lanes = Math.max(1, tab.lanes);
    const texts = (notes: number[]) =>
        [...notes].sort((a, b) => a - b).map((midi) => noteText(tab, midi));

    const pressStep = (step: number, { down, tap }: KeyPress) => {
        if (down) {
            if (shift) {
                onGesture({ length: step + 1, type: 'length' });
            } else if (held === null) {
                setHeld(step);
                heldActed.current = false;
            } else if (step !== held) {
                onGesture({ from: held, to: step, type: 'tie' });
                heldActed.current = true;
            }
            return;
        }
        if (held !== step) return;
        setHeld(null);
        if (!tap || heldActed.current) return;
        if (stepNotes(tab, step, loop) !== null || choices.notes.length === 0) {
            onGesture({ loop, step, type: 'toggle' });
        } else {
            onGesture({
                loop,
                notes: texts(choices.notes),
                steps: [step],
                type: 'notes',
            });
        }
    };

    const pressPad = (pad: string, midi: number, { down }: KeyPress) => {
        onLive?.(pad, midi, down);
        if (!down) {
            heldNotes.current.delete(midi);
            return;
        }
        if (held !== null) {
            const notes = stepNotes(tab, held, loop) ?? [];
            const next = notes.includes(midi)
                ? notes.filter((n) => n !== midi)
                : [...notes, midi].slice(-lanes);
            onGesture({
                loop,
                notes: texts(next),
                steps: [held],
                type: 'notes',
            });
            heldActed.current = true;
            return;
        }
        choose({
            notes:
                heldNotes.current.size > 0
                    ? [...choices.notes.filter((n) => n !== midi), midi].slice(
                          -lanes,
                      )
                    : [midi],
        });
        heldNotes.current.add(midi);
    };

    const sounding = new Set(soundingNotes(tab, playing[0]));
    const marked = new Set(
        held === null
            ? choices.notes
            : soundingNotes(tab, { loop, step: held }),
    );
    return (
        <>
            <Steps
                ghosts={tab.ghosts[0]}
                held={held}
                onPress={pressStep}
                playing={playing[0]}
                stepsPerCycle={tab.stepsPerCycle}
                voice={tab.voices[0]}
            />
            {notePadKeys().map(({ col, row, x, y }) => {
                const midi = padMidi(tab, choices, col, row);
                if (midi === null) return null;
                const lit: CellKind = sounding.has(midi)
                    ? 'padSounding'
                    : marked.has(midi)
                      ? held === null
                          ? 'padSelected'
                          : 'padStep'
                      : isRoot(tab.key, midi)
                        ? 'padRoot'
                        : inScale(tab.key, midi)
                          ? 'padLit'
                          : 'pad';
                return (
                    <Key
                        key={`${col},${row}`}
                        lit={lit}
                        onPress={(press) =>
                            pressPad(`${col},${row}`, midi, press)
                        }
                        x={x}
                        y={y}
                    />
                );
            })}
        </>
    );
}

/** A lane's steps, lit by what they play, with its length and playhead. A
 *  lane with no steps loops over a cycle. */
export function Steps({
    voice: steps,
    ghosts = [],
    stepsPerCycle,
    playing,
    held = null,
    onPress,
}: {
    voice: GridStep[] | null | undefined;
    ghosts?: GridStep[];
    stepsPerCycle: number;
    playing: Playing | undefined;
    held?: number | null;
    onPress: (step: number, press: KeyPress) => void;
}) {
    const voice = steps ?? [];
    const length = voice.length === 0 ? stepsPerCycle : voice.length;
    const loop = playing?.loop ?? 0;
    const keys = [];
    for (let i = 0; i < MAX_STEPS; i++) {
        const [x, y] = stepKey(i);
        const ghost = ghosts[i - voice.length];
        const step = voice[i] && stepInLoop(voice[i], loop);
        const lit: CellKind =
            i === held
                ? 'held'
                : i === playing?.step
                  ? 'cursor'
                  : i >= length
                    ? ghost && ghost.kind !== 'rest'
                        ? 'ghost'
                        : 'off'
                    : stepLight(step);
        keys.push(
            <Key
                key={i}
                lit={lit}
                onPress={(press) => onPress(i, press)}
                x={x}
                y={y}
            />,
        );
    }
    return <>{keys}</>;
}

function stepLight(step: GridStep | undefined): CellKind {
    if (!step || step.kind === 'rest') return 'empty';
    return step.kind === 'tie' ? 'tail' : 'onset';
}

/** The MIDI notes a step plays on `loop`: [] for one that sounds something
 *  the grid doesn't take apart, null for one that plays nothing. */
function stepNotes(tab: GridTab, step: number, loop: number): number[] | null {
    const raw = tab.voices[0]?.[step];
    const played = raw && stepInLoop(raw, loop);
    if (played?.kind === 'other') return [];
    return played?.kind === 'played'
        ? played.notes.flatMap((note) => noteMidi(tab, note) ?? [])
        : null;
}

/** The MIDI notes sounding at `at`, following a tie back to its note,
 *  into the loop before from the first step. */
function soundingNotes(tab: GridTab, at: Playing | undefined): number[] {
    if (!at) return [];
    const voice = tab.voices[0] ?? [];
    let { loop, step: k } = at;
    let step = voice[k] && stepInLoop(voice[k], loop);
    for (let back = 0; step?.kind === 'tie' && back < voice.length; back++) {
        if (k === 0) {
            k = voice.length;
            loop--;
        }
        k--;
        step = voice[k] && stepInLoop(voice[k], Math.max(loop, 0));
    }
    return step?.kind === 'played'
        ? step.notes.flatMap((note) => noteMidi(tab, note) ?? [])
        : [];
}
