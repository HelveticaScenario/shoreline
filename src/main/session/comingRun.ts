import {
    type PlayingControlOptions,
    withControlPlaying,
} from '../../shared/playingControls';
import { computeSemanticControlCommit } from '../../shared/controlCommit';
import type { SemanticControlIntent } from '../../shared/sessionTypes';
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
    private movedTempo: number | null = null;
    private code: string | null = null;
    /** The controls that moved before it was known what the run plays. */
    private readonly moves: Move[] = [];

    constructor(readonly bufferPath: string) {}

    /** What it plays, with every control as it was last left. */
    get source(): string {
        if (this.code === null) {
            throw new Error('The run has nothing to play yet');
        }
        return this.code;
    }

    /** `transport`, at the tempo its control was last left at. */
    get landingTransport(): PatchTransport {
        return {
            ...this.transport,
            tempo: this.movedTempo ?? this.transport.tempo,
        };
    }

    /** Takes `source`, of the text as it was when the run was asked for, as what it plays. */
    plays(source: string): void {
        this.code = this.moves.reduce(afterMove, source);
    }

    /** Writes a control that moved in what it plays. */
    move(...move: Move): void {
        if (this.code === null) {
            this.moves.push(move);
            return;
        }
        const [intent] = move;
        if (
            intent.kind === 'tempo' &&
            computeSemanticControlCommit(this.code, intent).result.reason !==
                'missing'
        ) {
            this.movedTempo = intent.value;
        }
        this.code = afterMove(this.code, move);
    }
}
