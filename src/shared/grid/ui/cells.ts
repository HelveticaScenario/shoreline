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
}

/** The four levels the grid lights at, besides off. */
export const DIM = 4;
export const MEDIUM = 8;
export const BRIGHT = 12;
export const FULL = 15;

/** The level the grid lights `cell` at. */
export function levelOf({ kind }: GridCell): number {
    switch (kind) {
        case 'off':
        // Past the length: off, and back when the lane lengthens.
        case 'ghost':
            return 0;
        // Dim, but clear of off: the steps a lane loops over show its length.
        case 'empty':
        case 'pad':
        case 'drumPad':
        case 'button':
        case 'option':
        case 'tab':
            return DIM;
        case 'tail':
        case 'padLit':
        case 'drumPadHits':
        case 'keyInScale':
        case 'flash':
            return MEDIUM;
        // A hit over the tie that holds it.
        case 'onset':
        case 'padRoot':
        case 'buttonOn':
            return BRIGHT;
        case 'cursor':
        case 'held':
        case 'padSelected':
        case 'padStep':
        case 'padSounding':
        case 'optionOn':
        case 'tabSelected':
            return FULL;
    }
}
