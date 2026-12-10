/**
 * The steps of a kit-mode `$grid`: a voice per kit hit that has any steps,
 * in kit order, one per line, each looping at its own length. Edits keep the
 * string's layout, rest spelling and the column alignment of its voices.
 */
import { DEFAULT_KIT } from '../dsl/miniNotation/kit';
import {
    joinVoices,
    restOf,
    setToken,
    setVoiceLength,
    splitVoices,
    voiceText,
    type VoiceText,
} from './stepLayout';
import { FULL_VELOCITY, isPlayed, writeStep } from './stepToken';

export class KitSteps {
    private readonly voices: VoiceText[];
    private readonly rest: string;
    /** What each step held before it was turned off, by `lane:step`. */
    private readonly turnedOff = new Map<string, string>();

    constructor(
        source: string,
        private readonly stepsPerCycle: number,
    ) {
        this.voices = splitVoices(source).filter((v) => v.tokens.length > 0);
        this.rest = restOf(source);
    }

    get text(): string {
        return joinVoices(this.voices);
    }

    /** The steps lane `lane` loops over: 0 while it has no voice. */
    laneLength(lane: number): number {
        return this.voiceOf(lane)?.tokens.length ?? 0;
    }

    /** Turn step `i` of lane `lane` on or off. */
    toggle(lane: number, i: number, velocity = FULL_VELOCITY): void {
        const voice = this.voiceOf(lane) ?? this.addVoice(lane);
        if (i >= voice.tokens.length) {
            setVoiceLength(voice, i + 1, () => this.rest);
        }
        const key = `${lane}:${i}`;
        const old = voice.tokens[i];
        if (isPlayed(old)) {
            this.turnedOff.set(key, old);
            this.set(voice, i, this.rest);
            this.dropIfSilent(voice);
            return;
        }
        this.set(
            voice,
            i,
            this.turnedOff.get(key) ??
                writeStep({
                    chance: '',
                    notes: [DEFAULT_KIT[lane]],
                    ratchet: '',
                    velocity,
                }),
        );
    }

    /** Make lane `lane` loop over `length` steps. */
    setLaneLength(lane: number, length: number): void {
        const voice = this.voiceOf(lane);
        if (voice) {
            setVoiceLength(voice, length, () => this.rest);
            this.dropIfSilent(voice);
        }
    }

    private set(voice: VoiceText, i: number, text: string): void {
        setToken(voice, i, text, this.voices.length > 1);
    }

    private voiceOf(lane: number): VoiceText | undefined {
        return this.voices.find((voice) => laneOf(voice) === lane);
    }

    /** A voice of a cycle of rests for `lane`, on a line of its own in kit order. */
    private addVoice(lane: number): VoiceText {
        const at = this.voices.findIndex((voice) => laneOf(voice) > lane);
        const index = at < 0 ? this.voices.length : at;
        const neighbour = this.voices[index - 1] ?? this.voices[index];
        const voice: VoiceText = neighbour
            ? {
                  lead: neighbour.lead,
                  seps: [...neighbour.seps],
                  tokens: [...neighbour.tokens],
                  trail: '',
              }
            : { lead: '', seps: [], tokens: [], trail: '' };
        voice.tokens.forEach((_, k) => setToken(voice, k, this.rest, true));
        setVoiceLength(voice, this.stepsPerCycle, () => this.rest);
        const lineLead =
            this.voices.slice(1).find(({ lead }) => lead.includes('\n'))
                ?.lead ?? '\n';
        if (index === 0 && neighbour) {
            neighbour.lead = lineLead;
        } else if (neighbour) {
            voice.lead = lineLead;
        }
        if (index === this.voices.length && neighbour) {
            voice.trail = neighbour.trail;
            neighbour.trail = '';
        }
        this.voices.splice(index, 0, voice);
        return voice;
    }

    /** Drop a voice that no longer plays a step. */
    private dropIfSilent(voice: VoiceText): void {
        if (voice.tokens.some(isPlayed)) {
            return;
        }
        const index = this.voices.indexOf(voice);
        const [next, previous] = [
            this.voices[index + 1],
            this.voices[index - 1],
        ];
        if (index === 0 && next) {
            next.lead = voice.lead;
        }
        if (!next && previous) {
            previous.trail = voice.trail;
        }
        this.voices.splice(index, 1);
    }
}

/** The kit lane `voice` plays: the lane of its first word. */
function laneOf(voice: VoiceText): number {
    const symbol = /[a-zA-Z][a-zA-Z0-9]*/.exec(voiceText(voice))?.[0];
    return symbol === undefined ? -1 : DEFAULT_KIT.indexOf(symbol);
}
