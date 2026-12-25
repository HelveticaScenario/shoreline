import type { DeviceMidiMessage, Synthesizer } from '@modular/core';

/** How long messages collect, so a chord crosses the network in one message. */
const BATCH_MS = 2;

type CapturingSynth = Pick<Synthesizer, 'captureMidi' | 'takeCapturedMidi'>;

/**
 * Hands what this computer's MIDI devices play to `send` while a session is
 * connected. Outside one, the engine collects nothing.
 */
export class LocalMidiCapture {
    private capturing = false;
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        private readonly synth: CapturingSynth,
        private readonly send: (messages: DeviceMidiMessage[]) => void,
    ) {}

    setConnected(connected: boolean): void {
        if (connected === this.capturing) {
            return;
        }
        this.capturing = connected;
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.synth.captureMidi(connected ? this.onPending : null);
    }

    private readonly onPending = (): void => {
        if (!this.capturing) {
            return;
        }
        this.timer ??= setTimeout(() => {
            this.timer = null;
            this.send(this.synth.takeCapturedMidi());
        }, BATCH_MS);
    };
}
