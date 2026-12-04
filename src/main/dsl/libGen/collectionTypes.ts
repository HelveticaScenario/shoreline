import {
    PIANOROLL_OPTIONS,
    TRACK_OPTIONS,
    renderOptionsJsDocList,
} from '../../../shared/dsl/trackOptions';
import { renderTrackTapMembers } from './functionDeclarations';
import {
    declared,
    extending,
    documented,
    libLines,
    type LibText,
    page,
} from './libText';

/** The signals a chain is made of, and what arrays have from them. */
export const COLLECTION_TYPES: readonly LibText[] = [
    extending(
        'ModuleChain',
        declared(
            'BaseCollection',
            `/**
 * Every signal in a patch: an ordered set of lanes, one voice each, with
 * chainable DSP methods. Indexing and iteration give one-lane collections
 * of the same type, so \`osc[0]\` is still a signal with every method.
 */
interface BaseCollection<Plain = Collection, Ranged = CollectionWithRange> extends ModuleChain<Plain, Ranged> {}`,
        ),
    ),
    declared(
        'BaseCollection',
        `class BaseCollection<Plain = Collection, Ranged = CollectionWithRange> {
  /** Number of lanes in the collection */
  readonly length: number;
  /** Lane \`index\` as a one-lane collection */
  readonly [index: number]: this;
  [Symbol.iterator](): Iterator<this>;

  /**
   * A collection of the same type holding the lanes from \`start\` up to but
   * not including \`end\`. Negative indices count from the end, as with
   * \`Array.prototype.slice\`.
   * @param start First index to include (default 0)
   * @param end Index to stop before (default: the collection's length)
   * @example chord: $saw(['c3', 'e3', 'g3', 'b3']).slice(1, 3)
   */
  slice(start?: number, end?: number): this;

  /**
   * Split into an array of consecutive collections of the same type, each
   * \`size\` lanes long except the last, which holds the remainder.
   *
   * \`\`\`js
   * const [low, high] = $saw(['c3', 'e3', 'g3', 'b3']).chunk(2)
   * sound: low.track({ pan: -5 })
   * sound2: high.track({ pan: 5 })
   * \`\`\`
   * @param size Lanes per chunk (a positive integer)
   */
  chunk(size: number): this[];

  /**
   * This collection's lanes followed by those of \`other\`, a collection of
   * the same type. A module with several outputs joins output by output: the
   * result has every output by name and still stands for whichever fits the
   * input it is plugged into. It also takes a plain signal, whose lanes
   * follow those of every output.
   *
   * \`\`\`js
   * const oscs = $enosc('c3').concat($enosc('g3'))
   * keys: oscs
   * keys2$2m: oscs._root.lpf('400hz')
   * \`\`\`
   * @param other A collection of the same type
   */
  concat(other: this): this;

  /**
   * Add scope visualization for all lanes, overlaid on one scope unless \`split\` is set.
   * The scope appears as an overlay in the editor.
   * @param config Scope configuration options
   * @param config.msPerFrame Time window in milliseconds (default 500)
   * @param config.triggerThreshold Trigger threshold in volts (optional)
   * @param config.triggerWaitToRender Whether the scope should wait to render until the buffer fills (default true). Only applicable if triggerThreshold is set.
   * @param config.range Voltage range for display as [min, max] tuple (default [-5, 5])
   * @param config.split Draw each lane in its own scope instead of overlaying them: 'vertical' stacks them top to bottom, 'horizontal' fits them side by side
   */
  scope(config?: ScopeConfig): this;

  /**
   * Draw the notes this signal plays as a piano roll under the call, with
   * the chords it plays named. A pattern's roll scrolls with the playhead in
   * the middle, the notes to come included; any other signal's scrolls
   * through the last \`history\` bars.
   *
   * Options:
${renderOptionsJsDocList(PIANOROLL_OPTIONS)}
   * @param config Piano roll options ({@link PianorollConfig})
   * @example lead: $saw($\`<c3:M7 a2:m7 d3:m9 g2:7^1>\`.pianoroll()).amp(0.3)
   */
  pianoroll(config?: PianorollConfig): this;

  /**
   * How this signal mixes into its track. A track is heard once its
   * statement is labelled: the label names it and sets its mute, solo and
   * channels (\`_name\` mutes, \`S_name\` solos, \`S__name\` does both, \`name$2\` plays on channels
   * 2 and 3, \`name$2m\` in mono on channel 2, \`name$drums\` into the group
   * track \`drums\`). The name then reads as the
   * track's final signal in the rest of the patch.
   *
   * Options:
${renderOptionsJsDocList(TRACK_OPTIONS)}
   * @param options Track options ({@link TrackOptions})
   * @example lead: $sine('c4').track({ gain: 2.5, pan: -2 })
   * @example
   * verb: $bus().plate()
   * keys: $saw('c3').track({ sends: [verb, 2] })
   */
  track(options?: TrackOptions): Track<this>;

  /**
   * Remap this signal from an explicit input range to a new output range.
   * Creates a $remap module internally.
   * @param outMin New minimum as {@link Poly<Signal>}
   * @param outMax New maximum as {@link Poly<Signal>}
   * @param inMin Input minimum as {@link Poly<Signal>}
   * @param inMax Input maximum as {@link Poly<Signal>}
   * @returns A {@link CollectionWithRange} carrying the remapped signal, still
   * rooted at a bus or group this signal is rooted at
   * @example $sine('c4').range(0, 1, -5, 5)
   * @see {@link CollectionWithRange.range} - for automatic input range
   */
  range(outMin: Poly<Signal>, outMax: Poly<Signal>, inMin: Poly<Signal>, inMax: Poly<Signal>): Ranged;

  /**
   * Pipe this signal through a transform function.
   *
   * Passes \`this\` to \`pipeFn\` and returns the result, enabling inline
   * functional transforms and reusable signal-processing helpers.
   *
   * @param pipeFn A function that receives this signal and returns a transformed value
   * @returns The return value of \`pipeFn\`
   *
   * @example
   * // Inline transform
   * $sine('a').pipe(s => s.amp(0.5).add(1))
   *
   * @example
   * // Reusable helper
   * const tremolo = (c) => c.amp($sine('10hz').range(4, 5))
   * tone: $saw('c').pipe(tremolo)
   */
  pipe<T>(pipeFn: (self: this) => T): T;
  /**
   * Pipe this signal through a transform for each element of an array.
   * Returns a {@link Collection} of every result's lanes, still rooted at a
   * bus or group this signal is rooted at.
   *
   * @param pipeFn A function that receives this signal and one element from the array
   * @param array An array whose elements are passed to \`pipeFn\` one by one
   * @returns A {@link Collection} with the lanes of every result
   *
   * @example
   * // 6 lanes
   * chord: $sine(['C4', 'E4', 'G4']).pipe(
   *   (s, cut) => $lpf(s, cut),
   *   ['440hz', '880hz'],
   * )
   */
  pipe<
    T extends Poly<Signal>,
    E extends string | number | boolean | bigint | symbol | null | undefined | object,
  >(
    pipeFn: (self: this, item: E) => T,
    array: readonly E[]
  ): Plain;

  /**
   * Pipe this signal through a transform, then mix the original and transformed
   * signals together using a \\$mix module.
   *
   * @param pipeFn A function that receives this signal and returns a signal to mix with the original
   * @param mix Optional crossfade as {@link Poly<Signal>}. 0 for only original, 5 for only transformed. Default is 2.5 for equal mix.
   * @returns A Collection from the \\$mix output
   *
   * @example
   * // Mix original with a filtered version
   * lead: $saw('c4').pipeMix(s => $lpf(s, '1000hz'))
   *
   * @example
   * // Mix with custom balance
   * lead: $saw('c4').pipeMix(s => $lpf(s, '1000hz'), 1.0)
   */
  pipeMix(pipeFn: (self: this) => Collection | CollectionWithRange, mix?: Poly<Signal> ): Plain;

  /**
   * Crossfade the signal this one was chained from against it. Follows a
   * chained module: \`sig.lpf('800hz').wet(2.5)\` mixes \`sig\` with its
   * filtered copy. After a stereo effect such as \`.plate()\`, which mixes
   * every voice into one stereo lane, the dry voices are mixed into one too.
   *
   * @param mix Dry/wet crossfade as {@link Poly<Signal>}. 0 = dry only, 5 = wet only. Default is 2.5 for an equal mix.
   * @returns A Collection from the \\$mix output
   *
   * @example keys: $saw('c3').plate().wet(1.5)
   */
  wet(mix?: Poly<Signal>): Plain;
}`,
    ),
    extending(
        'BaseCollection',
        declared(
            'Collection',
            `/**
 * A signal with chainable DSP methods: what every module returns, one
 * lane per voice.
 * 
 * Group signals with the $c() helper function. Supports iteration, indexing,
 * and spreading, each giving one-lane collections.
 * 
 * @example
 * const voices = $c($sine('c3'), $sine('e3'), $sine('g3'))
 * keys: voices.amp(0.5)          // Apply amplitude to all
 * for (const v of voices) v.scope()    // Iterate
 * const arr = [...voices]              // Spread to array
 * voices[0]                            // Index access
 *
 * @see {@link CollectionWithRange} - for signals with a known range
 * @see {@link $c} - helper to create Collection
 */
class Collection extends BaseCollection {
  protected constructor();
}`,
        ),
    ),
    extending(
        'BaseCollection',
        declared(
            'RangedCollection',
            `/**
 * A signal whose range the engine knows: a {@link CollectionWithRange}, or
 * a {@link RangedBusSignal} when rooted at a bus.
 */
class RangedCollection<Plain, Ranged extends Plain> extends BaseCollection<Plain, Ranged> {
  /** Sets a ranged collection apart from one whose range is unknown. */
  #ranged: true;
  protected constructor();

  /**
   * Remap from the signal's range, or from \`inMin\`–\`inMax\` when given, to a
   * new range.
   * @param outMin New minimum as {@link Poly<Signal>}
   * @param outMax New maximum as {@link Poly<Signal>}
   * @param inMin Input value that maps to \`outMin\` (default: the start of the signal's range)
   * @param inMax Input value that maps to \`outMax\` (default: the end of the signal's range)
   * @returns A {@link CollectionWithRange} carrying the remapped signal
   * @example $sine("1hz").range("C3", "C5")
   * @example $sine("1hz").range(0, 5).range(5, 0)  // flipped
   */
  override range(outMin: Poly<Signal>, outMax: Poly<Signal>, inMin?: Poly<Signal>, inMax?: Poly<Signal>): Ranged;
}`,
        ),
    ),
    extending(
        'RangedCollection',
        declared(
            'CollectionWithRange',
            `/**
 * A {@link Collection} whose range the engine knows, as LFOs, envelopes,
 * controls and other modulation sources return, and as chains that keep a
 * range (add, mul, round, erratic…) pass on. The range() method maps from it.
 * 
 * @example
 * const lfo = $sine('2hz')             // Outputs -5 to +5
 * lfo.range(200, 2000)                 // Remap to 200-2000
 * $adsr($clock._beatTrigger, { attack: 0.1 }).range(0, 1)
 * tone: $r($sine('1hz'), $sine('2hz')).range(0, 5)  // Each maps from its own range
 *
 * @see {@link Collection} - for signals without a known range
 * @see {@link $r} - helper to create CollectionWithRange
 */
class CollectionWithRange extends RangedCollection<Collection, CollectionWithRange> {
  protected constructor();
}`,
        ),
    ),
    extending(
        'BaseCollection',
        declared(
            'DeferredCollection',
            `/**
 * Placeholder lanes for signals assigned later, from {@link $deferred}:
 * use it as a signal now and call .set() before the end of the script, for
 * feedback loops and forward references.
 */
class DeferredCollection extends BaseCollection {
  protected constructor();

  /**
   * Set the signals for all lanes, cycling a narrower argument across
   * them. Bare {@link Signal} literals (numbers, note/Hz strings) are lifted
   * into $signal modules, matching $c — a string is one signal, not spread
   * into characters.
   * @param polySignal A {@link Poly<Signal>} (single signal or array) to distribute across the lanes
   */
  set(polySignal: Poly<Signal>): void;
}`,
        ),
    ),
    extending(
        'Collection',
        declared(
            'TrackTap',
            `/**
 * A track's final signal, as its label's name reads and as {@link $trackTap}
 * returns it. As a {@link Collection} it is the track's audio after its pan,
 * gain and mute/solo gate: one lane, stereo for a stereo track.
 */
class TrackTap extends Collection {
  protected constructor();
${renderTrackTapMembers()}
}`,
        ),
    ),
    libLines([
        'interface Array<T> {',
        documented(
            'Array.pipe',
            page('type', 'Collection'),
            `  /**
   * Pipe this array through a transform function.
   *
   * Passes \`this\` to \`pipeFn\` and returns the result, enabling inline
   * functional transforms and method chaining on any array.
   *
   * @param pipeFn A function that receives this array and returns a transformed value
   * @returns The return value of \`pipeFn\`
   *
   * @example
   * // Pipe an array of outputs
   * keys: [$sine('c3'), $sine('e3'), $sine('g3')].pipe(all => $mix(all))
   */
  pipe<U>(this: this, pipeFn: (self: this) => U): U;`,
        ),
        '}',
    ]),
];
