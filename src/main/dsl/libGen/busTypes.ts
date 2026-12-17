import {
    BUS_TRACK_OPTIONS,
    TRACK_OPTIONS,
    renderOptionsJsDocList,
} from '../../../shared/dsl/trackOptions';
import { declared, extending, type LibText } from './libText';

/** Grooves, control groups, buses, group tracks and phase warps. */
export const BUS_TYPES: readonly LibText[] = [
    declared(
        'GrooveTemplate',
        `/**
 * Groove template: per-step timing offsets and velocities over a grid. Step
 * offsets are in grid steps (positive = late), and the template repeats every
 * timing.length steps.
 */
interface GrooveTemplate {
  /** Per-step timing offset in grid steps (positive = late). */
  timing: number[];
  /** Per-step velocity (0-1), one per timing entry; every step is 1 when omitted. */
  velocity?: number[];
  /** Grid steps per cycle (default 16 = sixteenth notes in a 4/4 bar). */
  grid?: number;
  /** Timing strength: scales every offset (0 = straight, default 1 = as written). */
  amount?: number;
  /** Velocity strength (0 = every step full, default 1 = as written). */
  velocityAmount?: number;
  /** Largest random timing offset per step, in grid steps (default 0). */
  random?: number;
  /** Seed for the per-step random offsets. */
  seed?: number;
}`,
    ),
    declared(
        'ControlGroup',
        `/**
 * A reference to a group of controls in the Control panel, created by
 * {@link $cGroup}. Pass it as a control's \`group\` argument (or another
 * group's \`group\` param) to place that control inside the group.
 */
interface ControlGroup {
    /** The group's display label. */
    readonly label: string;
}`,
    ),
    declared(
        'ControlGroupParams',
        `/** Options for {@link $cGroup}. */
interface ControlGroupParams {
    /** Whether the group starts collapsed (must be a true/false literal). The Control panel rewrites it when the header is clicked. */
    collapsed?: boolean;
    /** The {@link ControlGroup} to nest this group in (a $cGroup call or a const bound to one). */
    group?: ControlGroup;
}`,
    ),
    declared(
        'Bus',
        `/**
 * A send-return bus, from {@link $bus}: what tracks send to by its track's
 * name. It is not a signal: its track plays its mix, through the function
 * given to \`$bus\`.
 */
class Bus {
  private constructor();
  /** Sets a bus apart from any other value. */
  #bus: true;

  /**
   * How the bus mixes into its track. It goes only on the track's whole value.
   *
   * Options:
${renderOptionsJsDocList(BUS_TRACK_OPTIONS)}
   * @param options Track options ({@link BusTrackOptions})
   * @example
   * verb: $bus(mix => mix.plate()).track({ gain: 3 })
   * keys: $saw('c3').track({ sends: [verb, 2] })
   */
  track(options?: BusTrackOptions): Track<Bus>;
}`,
    ),
    declared(
        'BusTap',
        `/**
 * A bus track, as its label's name reads: what the \`sends\` option of other
 * tracks takes, with the bus's mixer controls. It has no audio: a bus's audio
 * is processed only on its own track, in the function given to \`$bus\`.
 */
class BusTap {
  private constructor();
  /** Sets a bus track's name apart from any other track's. */
  #busTrack: true;
  /** 5V while the bus is audible, 0V while it is muted. */
  readonly active: CollectionWithRange;
  /**
   * The bus's gain (5 = unity), as the mixer's fader shows it.
   * Ranged 0 to 10, or the gain signal's own range when it declares one.
   */
  readonly level: CollectionWithRange;
  /**
   * The bus's pan (-5 left to +5 right). Ranged -5 to 5, or the pan signal's
   * own range when it declares one.
   */
  readonly panning: CollectionWithRange;
}`,
    ),
    declared(
        'Group',
        `/**
 * A group, from {@link $group}: the sum of the tracks whose labels name its
 * track. It is not a signal: its track plays the sum, through the function
 * given to \`$group\`.
 */
class Group {
  private constructor();
  /** Sets a group apart from any other value. */
  #group: true;

  /**
   * How the group mixes into its track. It goes only on the track's whole value.
   *
   * Options:
${renderOptionsJsDocList(TRACK_OPTIONS)}
   * @param options Track options ({@link TrackOptions})
   * @example
   * kick$drums: $tr808.kick($\`x ~ x ~\`)
   * drums: $group(mix => mix.comp()).track({ gain: 4 })
   */
  track(options?: TrackOptions): Track<Group>;
}`,
    ),
    extending(
        'TrackTap',
        declared(
            'GroupTap',
            `/**
 * A group track's final signal, as its label's name reads: a
 * {@link TrackTap} whose name other tracks' labels end in to play into it.
 */
class GroupTap extends TrackTap {
  private constructor();
  /** Sets a group track's name apart from any other track's. */
  #groupTrack: true;
}`,
        ),
    ),
    declared(
        '$phase',
        `/**
 * Phase warps for modules that accept a {@link PhaseWarp} (the \`phase\`
 * param of \`$wavetable\`, \`$enosc\` and \`$pWarp\`).
 *
 * Each helper returns a {@link PhaseWarp} whose inner signal-valued field
 * accepts a constant, a module output, or any other {@link Signal}.
 *
 * Warps compose via the optional second argument. \`.pipe(fn)\` passes
 * the warp to \`fn\` and returns the result — same API as \`Collection.pipe\`.
 *
 * \`pulsar\`, \`crush\` and \`feedback\` are the 4ms Ensemble Oscillator's
 * twist modes. Every amount is a 0–5 knob (bend: -5..5). A warp can hold at
 * most 8 stages, 4 of them \`feedback\`.
 *
 * @example
 * // Compose two warps (mirror feeds into bend):
 * const warp2 = $phase.mirror(2.5, $phase.bend(1.5))
 *
 * // Compose three warps left-to-right:
 * const warp3 = $phase.mirror(2.5, $phase.bend(1.5, $phase.fold(1)))
 *
 * // Generic function application via .pipe:
 * const addBend = (t: PhaseWarp) => $phase.bend(1.5, t)
 * const piped = $phase.mirror(2.5).pipe(addBend)
 */
const $phase: {
    /** Reflect the phase around its midpoint by \`amount\` (0–5). */
    mirror(amount: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /** Bend the phase curve by \`amount\` (-5..5; 0 is linear, negative bends the other way). */
    bend(amount: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /** Hard-sync: run the phase 1× to 16× faster, restarting each cycle (0–5). */
    sync(ratio: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /** Fold the phase back on itself by \`amount\` (0–5). */
    fold(amount: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /** Pulse-width modulation warp with duty cycle \`width\` (0–5; 2.5 is even). */
    pwm(width: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /**
     * Pulsar: play each cycle up to 64× faster, then rest (0–5). Antialiased
     * when the reading module knows its pitch.
     */
    pulsar(amount: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /** Crush: XOR the phase with scaled copies of itself (0–5). */
    crush(amount: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
    /**
     * Feedback: offset the phase by a lowpassed sine of its own output (0–5).
     * Each stage keeps its own state per lane or voice.
     */
    feedback(amount: Poly<Signal>, next?: PhaseWarp): PhaseWarp;
};`,
    ),
];
