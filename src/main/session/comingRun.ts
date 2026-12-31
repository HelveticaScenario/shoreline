import {
    type PlayingControlOptions,
    withControlPlaying,
} from '../../shared/playingControls';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
import type { PatchTransport } from './sessionTypesInternal';

type Move = readonly [SemanticControlIntent, PlayingControlOptions];

const afterMove = (source: string, [intent, options]: Move): string =>
    withControlPlaying(source, intent, options) ?? source;

/** A run on its way to playing, from when a performer asks for it. */
export class ComingRun {
    /** What a patch that sets no tempo or time signature plays at. */
    transport: PatchTransport = { denominator: 4, numerator: 4, tempo: 120 };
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
        if (this.code !== null) {
            this.code = afterMove(this.code, move);
        }
    }
}
