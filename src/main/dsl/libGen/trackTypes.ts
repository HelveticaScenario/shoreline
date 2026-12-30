import {
    BUS_TRACK_OPTIONS,
    PIANOROLL_OPTIONS,
    TRACK_OPTIONS,
    renderOptionMembers,
} from '../../../shared/dsl/trackOptions';
import { declared, type LibText } from './libText';

/** Audio file metadata, tracks, and the options of the methods that end a chain. */
export const TRACK_TYPES: readonly LibText[] = [
    declared(
        'WavMeta',
        `/**
 * What \`$wavMeta\` reads from an audio file. Times are in seconds.
 */
type WavMeta = {
  readonly path: string;
  readonly channels: number;
  readonly sampleRate: number;
  readonly frameCount: number;
  readonly duration: number;
  /** Bits per sample; 32 for MP3, Vorbis and Opus, which store no fixed depth. */
  readonly bitDepth: number;
  /** Root note of the sample, in V/Oct. */
  readonly pitch?: number;
  readonly playback?: 'one-shot' | 'loop';
  readonly bpm?: number;
  readonly beats?: number;
  readonly timeSignature?: {
    readonly num: number;
    readonly den: number;
  };
  /** Number of bars the sample spans, computed from BPM and time signature. E.g. an exact 2-bar loop is \`2.0\`; a 2.64-bar buffer is \`2.64\`. Absent when no BPM could be derived. */
  readonly barCount?: number;
  readonly loops: ReadonlyArray<{
    readonly type: 'forward' | 'pingpong' | 'backward';
    readonly start: number;
    readonly end: number;
  }>;
  readonly cuePoints: ReadonlyArray<{
    readonly position: number;
    readonly label: string;
  }>;
};`,
    ),
    declared(
        'Send',
        `/**
 * A send to a bus, named by its track's name: the name alone sends at full
 * level, a \`[name, level]\` pair at a linear \`level\` (5 = full, 0 = none).
 */
type Send = BusTap | [bus: BusTap, level: SendLevel];`,
    ),
    declared(
        'SendLevel',
        `/**
 * A send's level: any signal but a track's name, which in a send is always
 * another bus to send to. Wrap a track's name to use it as a level:
 * \`[bus, $c(name)]\`.
 */
type SendLevel = Poly<Signal> & { readonly active?: never };`,
    ),
    declared(
        'TrackOptions',
        `/**
 * Options of {@link BaseCollection.track}: how a track mixes into the
 * mixer. Its name, mute, solo and channels come from its label.
 */
interface TrackOptions {
${renderOptionMembers(TRACK_OPTIONS)}
}`,
    ),
    declared(
        'BusTrackOptions',
        `/**
 * Options of {@link Bus.track}: those of {@link TrackOptions} but
 * \`sends\`, since a bus cannot send to another bus.
 */
interface BusTrackOptions {
${renderOptionMembers(BUS_TRACK_OPTIONS)}
}`,
    ),
    declared(
        'ScopeConfig',
        `/** Options of a scope, from \`.scope()\`. */
interface ScopeConfig {
  /** Time window in milliseconds, or tempo-synced 'beat' / 'bar' (defaults to 500 ms, or 'bar' for gates/triggers) */
  timebase?: number | 'beat' | 'bar';
  /** Voltage range for display as [min, max] (defaults to [-5, 5], or [0, 5] for gates/triggers) */
  range?: [number, number];
  /** Triggering: omitted/false for free-running roll, true for 0 V rising trigger, a threshold in volts (draggable on the scope), or 'single' / ['single', volts] for single-shot capture */
  trigger?: number | boolean | 'single' | ['single', number];
  /** Align every trace's trigger to one lane or stereo side (e.g. 'L', 'R', 0, or [1, 'R']). By default each trace triggers independently */
  triggerSource?: number | 'L' | 'R' | [number, 'L' | 'R'];
  /** Draw each lane in its own scope instead of overlaying them: 'vertical' stacks them top to bottom, 'horizontal' fits them side by side, and 'stereo' puts L/R side by side while stacking lanes vertically */
  split?: 'vertical' | 'horizontal' | 'stereo';
  /** Total height of the scope in pixels (default 128; single-pane 128–400, scales with rows when split). Dragging the bottom edge updates this in code */
  height?: number;
}`,
    ),
    declared(
        'PianorollConfig',
        `/** Options of a piano roll, from \`.pianoroll()\`. */
interface PianorollConfig {
${renderOptionMembers(PIANOROLL_OPTIONS)}
}`,
    ),
    declared(
        'Track',
        `/**
 * A signal, bus or group with how its track plays into the mix, from \`.track()\`,
 * which goes only on a track's whole value:
 * \`lead: $saw('c3').track({ pan: -2 })\`. Only \`.scope()\` chains on it.
 */
class Track<S = Collection> {
  private constructor();
  /** Sets a track apart from what it was made from. */
  #source: S;

  /**
   * Scope the track's mixdown: one lane, mono or stereo, after its pan,
   * spread and gain.
   * @param config Scope configuration options
   * @example lead: $saw(['c3', 'e3']).track({ pan: -2 }).scope()
   */
  scope(config?: ScopeConfig): this;
}`,
    ),
];
