import { AsyncLocalStorage } from 'node:async_hooks';
import {
    bindingMatches,
    midiNoteNumber,
    SONG_MIDI_MAX_BINDINGS,
    songMidiBindingSchema,
    type SongMidiBinding,
    type SongMidiEvent,
} from '../shared/song/songMidi';
import { DECIDE_AHEAD, type SongPress } from './protocol';

type EventKind = SongMidiEvent['kind'];

/**
 * Calls `fn(arg)` in the run's context once the script next yields, so it
 * runs under the timeout, then `onDone`, or `onError` with what it throws or
 * rejects with.
 */
export type Later = (
    fn: unknown,
    arg: number | undefined,
    onDone: () => void,
    onError: (error: unknown) => void,
) => void;

interface Handler {
    binding: SongMidiBinding;
    kind: EventKind;
    fn: unknown;
    /** Whether its last call threw. */
    failing: boolean;
}

/** A note `loopUntil` waits on, from arrangement bar `since`, where the loop begins. */
interface Armed {
    binding: SongMidiBinding;
    since: number;
    /** How many of the loop's decisions read it up to `seeks`. */
    decisions: number;
}

/** The press or turn whose handler runs, at arrangement bar `position` and song bar `song`. */
export interface Handled {
    position: number;
    song: number;
}

/** What a run's MIDI side tells the run and reads of it. */
export interface RunMidiHost {
    /** The run's deduped bindings, each time they change. */
    listen: (bindings: SongMidiBinding[]) => void;
    /** What a handler threw. */
    failed: (error: unknown) => void;
    /** Every handler that threw has since run without an error. */
    recovered: () => void;
    /** The arrangement bar the run's next cue starts at. */
    time: () => number;
}

const keyOf = ({ channel, device, kind, number }: SongMidiBinding) =>
    JSON.stringify([kind, number, channel ?? null, device ?? null]);

function controllerNumber(number: unknown): number {
    if (
        typeof number !== 'number' ||
        !Number.isInteger(number) ||
        number < 0 ||
        number > 127
    ) {
        throw new RangeError('midi.cc() takes a controller number, 0–127');
    }
    return number;
}

function noteNumber(note: unknown): number {
    if (typeof note !== 'number' && typeof note !== 'string') {
        throw new TypeError(
            "midi.note() takes a note number, 0–127, or a name like 'c4'",
        );
    }
    return midiNoteNumber(note);
}

function bindingOf(
    call: 'note' | 'cc',
    number: unknown,
    options: unknown,
): SongMidiBinding {
    const n = call === 'cc' ? controllerNumber(number) : noteNumber(number);
    if (options !== undefined && (typeof options !== 'object' || !options)) {
        throw new TypeError(`midi.${call}() takes { channel?, device? }`);
    }
    const { channel, device } = (options ?? {}) as {
        channel?: unknown;
        device?: unknown;
    };
    const parsed = songMidiBindingSchema.safeParse({
        kind: call,
        number: n,
        ...(channel === undefined ? {} : { channel }),
        ...(device === undefined ? {} : { device }),
    });
    if (parsed.success) {
        return parsed.data;
    }
    throw parsed.error.issues[0].path[0] === 'channel'
        ? new RangeError(`midi.${call}() takes { channel } from 1 to 16`)
        : new TypeError(
              `midi.${call}() takes { device }, part of an input's name`,
          );
}

/**
 * The MIDI side of one song run: the notes and controllers its handlers and
 * `loopUntil` signals listen to, and the handlers it calls as their events
 * come. A handler runs in an async context of its own that holds the song
 * bar of its event, so the song API knows a handler's call from
 * `arrange()`'s. Every press it hears stays in `presses`, by its stamp, for
 * the loops to read. A loop over a note that decides while the run's next
 * cue starts at or before `seeks` reads no press and ends after one pass:
 * every one during a seek, and for a run replaying a song a seek started,
 * those that decided on the way to the cue it landed on.
 */
export class RunMidi {
    private handlers: Handler[] = [];
    /** Each distinct binding `midi` named, its index the handle the script holds. */
    private readonly bindings: SongMidiBinding[] = [];
    private readonly handles = new Map<string, number>();
    private readonly armed = new Map<number, Armed>();
    private nextArm = 0;
    private listened = '[]';
    private later: Later | null = null;
    private readonly handling = new AsyncLocalStorage<Handled>();
    seeks = -Infinity;

    /** `presses`: those the song heard before the run started. */
    constructor(
        private readonly run: RunMidiHost,
        private readonly presses: SongPress[],
    ) {}

    /** The context's way to call a handler, once the song API is installed. */
    attach(later: Later): void {
        this.later = later;
    }

    /** The event whose handler is running, or null in `arrange()`. */
    handled(): Handled | null {
        return this.handling.getStore() ?? null;
    }

    /**
     * Calls the handlers `event` matches, as of arrangement bar `position`
     * and song bar `song`, and keeps a press for the loops. Returns whether
     * a handler waits to run: the context runs it once it next evaluates.
     */
    deliver(event: SongMidiEvent, position: number, song: number): boolean {
        if (event.kind === 'press') {
            this.presses.push({ event, position, song });
        }
        const { later } = this;
        const due = this.handlers.filter(
            ({ binding, kind }) =>
                kind === event.kind && bindingMatches(binding, event),
        );
        if (!later || due.length === 0) {
            return false;
        }
        const arg = event.kind === 'release' ? undefined : event.value;
        for (const handler of due) {
            this.handling.run({ position, song }, () =>
                later(
                    handler.fn,
                    arg,
                    () => this.succeeded(handler),
                    (error) => {
                        handler.failing = true;
                        this.run.failed(error);
                    },
                ),
            );
        }
        return true;
    }

    /** Throws when a MIDI handler calls `name`, which belongs to `arrange()`. */
    arranging(name: string): void {
        if (this.handled() !== null) {
            throw new Error(
                `${name}() belongs to arrange(); a MIDI handler launches scenes with queue()`,
            );
        }
    }

    /** Drops every handler and signal: the run ended. */
    clear(): void {
        this.handlers = [];
        this.armed.clear();
    }

    /** The song API's side of `midi.note`, `midi.cc` and `loopUntil`'s notes. */
    host() {
        return {
            /** Checks a `midi.note`'s or `midi.cc`'s arguments; its handle. */
            binding: (
                call: 'note' | 'cc',
                number: unknown,
                options: unknown,
            ) => {
                const binding = bindingOf(call, number, options);
                const key = keyOf(binding);
                const known = this.handles.get(key);
                if (known !== undefined) {
                    return known;
                }
                this.handles.set(key, this.bindings.push(binding) - 1);
                return this.bindings.length - 1;
            },
            on: (handle: number, kind: EventKind, fn: unknown) => {
                if (typeof fn !== 'function') {
                    throw new TypeError(
                        `on${kind[0].toUpperCase()}${kind.slice(1)}() takes a function`,
                    );
                }
                const binding = this.bindingAt(handle);
                this.checkRoom(binding);
                this.handlers.push({ binding, failing: false, fn, kind });
                this.post();
            },
            /** Waits on the note from the run's time, where the loop begins. */
            arm: (handle: number) => {
                const binding = this.bindingAt(handle);
                this.checkRoom(binding);
                const id = this.nextArm++;
                this.armed.set(id, {
                    binding,
                    decisions: 0,
                    since: this.run.time(),
                });
                this.post();
                return id;
            },
            /**
             * Whether the note was pressed after its loop began and before
             * the bar the loop decides at now, by the press's stamp; up to
             * `seeks`, whether the loop played a pass.
             */
            pressed: (id: number) => {
                const armed = this.armed.get(id);
                const time = this.run.time();
                const before = time - DECIDE_AHEAD;
                if (armed && time <= this.seeks) {
                    return armed.decisions++ > 0;
                }
                return (
                    armed !== undefined &&
                    this.presses.some(
                        ({ event, position }) =>
                            position >= armed.since &&
                            position < before &&
                            bindingMatches(armed.binding, event),
                    )
                );
            },
            disarm: (id: number) => {
                if (this.armed.delete(id)) {
                    this.post();
                }
            },
            arranging: (name: string) => this.arranging(name),
        };
    }

    private succeeded(handler: Handler): void {
        if (!handler.failing) {
            return;
        }
        handler.failing = false;
        if (!this.handlers.some(({ failing }) => failing)) {
            this.run.recovered();
        }
    }

    private bindingAt(handle: number): SongMidiBinding {
        const binding = this.bindings[handle];
        if (!binding) {
            throw new TypeError('Listen through midi.note() or midi.cc()');
        }
        return binding;
    }

    private listening(): Map<string, SongMidiBinding> {
        return new Map(
            [
                ...this.handlers.map(({ binding }) => binding),
                ...[...this.armed.values()].map(({ binding }) => binding),
            ].map((binding) => [keyOf(binding), binding]),
        );
    }

    private checkRoom(binding: SongMidiBinding): void {
        const listening = this.listening();
        if (
            !listening.has(keyOf(binding)) &&
            listening.size >= SONG_MIDI_MAX_BINDINGS
        ) {
            throw new RangeError(
                `A song listens to at most ${SONG_MIDI_MAX_BINDINGS} notes and controllers`,
            );
        }
    }

    private post(): void {
        const bindings = [...this.listening().values()];
        const json = JSON.stringify(bindings);
        if (json !== this.listened) {
            this.listened = json;
            this.run.listen(bindings);
        }
    }
}
