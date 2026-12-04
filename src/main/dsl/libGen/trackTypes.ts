import {
    BUS_TRACK_OPTIONS,
    PIANOROLL_OPTIONS,
    TRACK_OPTIONS,
    renderOptionMembers,
} from '../../../shared/dsl/trackOptions';
import { declared, type LibText } from './libText';

/** WAV metadata, tracks, and the options of the methods that end a chain. */
export const TRACK_TYPES: readonly LibText[] = [
    declared(
        'WavMeta',
        `/**
 * What \`$wavMeta\` reads from a WAV file. Times are in seconds.
 */
type WavMeta = {
  readonly path: string;
  readonly lanes: number;
  readonly sampleRate: number;
  readonly frameCount: number;
  readonly duration: number;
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
  /** Time window in milliseconds (default 500) */
  msPerFrame?: number;
  /** Trigger threshold in volts */
  triggerThreshold?: number;
  /** Whether the scope waits to render until the buffer fills (default true). Only applies with a triggerThreshold */
  triggerWaitToRender?: boolean;
  /** Voltage range for display as [min, max] (default [-5, 5]) */
  range?: [number, number];
  /** Draw each lane in its own scope instead of overlaying them: 'vertical' stacks them top to bottom, 'horizontal' fits them side by side */
  split?: 'vertical' | 'horizontal';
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
 * A signal, bus or group with how it mixes into the mixer, from \`.track()\`,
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
