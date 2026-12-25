import { numberText, quoteText } from '@shoreline/lang';
import {
    formatHzLiteral,
    parseSliderValue,
    voltsToHz,
    voltsToNoteName,
    type SliderUnit,
} from './sliderUnits';

/**
 * Format slider volts as a source literal in the slider's own unit, keeping
 * the quote style of the literal it replaces. Also returns the volts that
 * literal parses back to, so the engine and the code agree exactly.
 */
export function sliderLiteral(
    unit: SliderUnit,
    volts: number,
    quote: string,
): { text: string; volts: number } {
    if (unit === 'number') {
        const text = numberText(volts);
        return { text, volts: Number(text) };
    }
    const body =
        unit === 'hz'
            ? formatHzLiteral(voltsToHz(volts))
            : voltsToNoteName(volts);
    const q = quote === '"' || quote === '`' ? quote : "'";
    return { text: quoteText(body, q), volts: parseSliderValue(body).volts };
}
