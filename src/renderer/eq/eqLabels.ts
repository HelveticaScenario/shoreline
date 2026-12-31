import type { EqSectionType } from './eqMath';

export const TYPE_LABELS: Record<EqSectionType, string> = {
    highShelf: 'High shelf',
    highpass: 'Highpass',
    lowShelf: 'Low shelf',
    lowpass: 'Lowpass',
    notch: 'Notch',
    peak: 'Peak',
};

/** L/R for a stereo pair of lists, lane numbers otherwise. */
export function laneLabel(index: number, count: number): string {
    if (count === 2) {
        return index === 0 ? 'L' : 'R';
    }
    return String(index + 1);
}
