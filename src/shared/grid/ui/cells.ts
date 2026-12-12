/** What a key shows, and the level each kind of key is lit at. */

export type CellKind =
    | 'off'
    /** A step inside the lane's length that plays nothing. */
    | 'empty'
    /** A step past the lane's length that lengthening brings back. */
    | 'ghost'
    | 'onset'
    /** A step a tie holds. */
    | 'tail'
    /** The step playing now. */
    | 'cursor'
    | 'held'
    /** A note outside the key. */
    | 'pad'
    /** A note in the key. */
    | 'padLit'
    /** A kit pad whose lane plays nothing. */
    | 'drumPad'
    /** A kit pad whose lane plays. */
    | 'drumPadHits'
    | 'padRoot'
    /** The notes new steps take, or the kit lane selected. */
    | 'padSelected'
    /** The notes of the step held. */
    | 'padStep'
    /** A note, or a kit lane, sounding now. */
    | 'padSounding'
    | 'button'
    | 'buttonOn'
    /** A choice on the scale screen, and the one chosen. */
    | 'option'
    /** A note of the chosen scale on the scale screen's keyboard, not its
     *  root. */
    | 'keyInScale'
    | 'optionOn'
    | 'tab'
    | 'tabSelected'
    /** A tab that started a step just now. */
    | 'flash';

export interface GridCell {
    kind: CellKind;
    /** `onset`: the step's velocity, 0–5. */
    velocity?: number;
}

/** The level the grid lights `cell` at. */
export function levelOf(cell: GridCell): number {
    switch (cell.kind) {
        case 'off':
            return 0;
        case 'pad':
            return 1;
        // Dim, but clear of off: the steps a lane loops over show its length.
        case 'empty':
            return 2;
        case 'ghost':
        case 'drumPad':
            return 3;
        case 'padLit':
        case 'button':
        case 'option':
        case 'tab':
            return 4;
        case 'tail':
            return 5;
        case 'drumPadHits':
            return 6;
        case 'onset':
            return 6 + Math.round(cell.velocity ?? 5);
        case 'padRoot':
            return 7;
        case 'keyInScale':
            return 8;
        case 'flash':
            return 9;
        case 'padSelected':
        case 'padStep':
            return 11;
        case 'buttonOn':
            return 12;
        case 'cursor':
        case 'held':
        case 'optionOn':
        case 'padSounding':
        case 'tabSelected':
            return 15;
    }
}
