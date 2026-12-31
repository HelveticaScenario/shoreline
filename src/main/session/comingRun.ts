import {
    type PlayingControlOptions,
    withControlPlaying,
} from '../../shared/playingControls';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import type {
    SemanticControlIntent,
    TempoControl,
} from '../../shared/sessionTypes';
import type { PatchTransport } from './sessionTypesInternal';

type Move = readonly [SemanticControlIntent, PlayingControlOptions];

const afterMove = (source: string, [intent, options]: Move): string =>
    withControlPlaying(source, intent, options) ?? source;

/** A run on its way to playing, from when a performer asks for it. */
export class ComingRun {
    /** What a patch that sets no tempo or time signature plays at. */
    transport: PatchTransport = { denominator: 4, numerator: 4, tempo: 120 };
    /** The tempo it was last moved to, which `transport`, read from what it
     *  plays at some point, can lack. */
    private movedTempo: TempoControl | null = null;
    private code: string | null = null;
    /** The controls that moved since it was asked for. */
    private moves: readonly Move[] = [];

    constructor(readonly bufferPath: string) {}

    /** What it plays, with every control as it was last left. */
    get source(): string {
        if (this.code === null) {
            throw new Error('The run has nothing to play yet');
        }
        return this.code;
    }

    /** `transport`, at the tempo its control was last left at if its code still has that. */
    get landingTransport(): PatchTransport {
        const { movedTempo, source, transport } = this;
        const isInCode =
            movedTempo !== null &&
            computeSemanticControlCommit(source, movedTempo).result.reason ===
                'no-change';
        return isInCode ? { ...transport, tempo: movedTempo.value } : transport;
    }

    /** Takes `source`, of the text as it was when the run was asked for, as what it plays. */
    plays(source: string): void {
        this.code = this.moves.reduce(afterMove, source);
    }

    /**
     * Has another run of the buffer, `landed`, play before it. A control that
     * run plays at another value than it was moved to was set there since, so
     * that value stands. Returns what undoes this if that run is cancelled.
     */
    goAfter(landed: string): () => void {
        const before = this.moves;
        const kept = before.filter(
            (move) => afterMove(landed, move) === landed,
        );
        this.moves = kept;
        return () => {
            this.moves = [...before, ...this.moves.slice(kept.length)];
        };
    }

    /** Writes a control that moved in what it plays. */
    move(...move: Move): void {
        this.moves = [...this.moves, move];
        const [intent] = move;
        if (intent.kind === 'tempo') {
            this.movedTempo = intent;
        }
        if (this.code !== null) {
            this.code = afterMove(this.code, move);
        }
    }
}
