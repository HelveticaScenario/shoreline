import {
    booleanLiteral,
    controlLiteral,
    diffEdit,
    expressionOf,
    offsetAfter,
    type ResolvedControls,
    type SourceSpan,
} from '@shoreline/lang';
import { tryParseSliderValue } from '../../shared/dsl/sliderUnits';

/** The slider value `text` writes out, or null for any other code. */
function sliderValue(text: string) {
    const expression = expressionOf(text);
    return tryParseSliderValue(expression && controlLiteral(expression));
}

/**
 * `controls`, read from the code `before`, moved to their places in the code
 * `after` without reading it again: each call moves with the text around it,
 * and a value follows its own literal. Null when the edit replaces the start of
 * a call, which leaves its place unknown.
 */
export function followControls(
    controls: ResolvedControls,
    before: string,
    after: string,
): ResolvedControls | null {
    const edit = diffEdit(before, after);
    if (!edit) {
        return controls;
    }
    if (
        edit.text.includes('@collapsed') ||
        before.slice(edit.start, edit.end).includes('@collapsed')
    ) {
        return null;
    }
    const placed = [
        ...controls.sliders,
        ...controls.buttons,
        ...controls.groups,
    ].every(({ callStart }) => offsetAfter([edit], callStart) !== null);
    if (!placed) {
        return null;
    }
    const moved = (offset: number) => offsetAfter([edit], offset) ?? edit.start;
    const call = <C extends { callStart: number; argsStart: number }>(
        c: C,
    ) => ({
        ...c,
        argsStart: moved(c.argsStart),
        callStart: moved(c.callStart),
    });
    // Text typed at either end of a literal is part of it.
    const literal = ({ end, start }: SourceSpan) => ({
        end: moved(end),
        start: start <= edit.start ? start : moved(start),
    });
    const textIn = ({ end, start }: SourceSpan) =>
        after.slice(start, end).trim();

    return {
        buttons: controls.buttons.map((button) => {
            const stateRange = button.stateRange && literal(button.stateRange);
            const state =
                stateRange && !button.incomplete
                    ? booleanLiteral(expressionOf(textIn(stateRange)))
                    : null;
            return {
                ...call(button),
                stateRange,
                value: state ?? button.value,
            };
        }),
        groups: controls.groups.map(call),
        sliders: controls.sliders.map((slider) => {
            const valueRange = literal(slider.valueRange);
            const value = slider.incomplete
                ? null
                : sliderValue(textIn(valueRange));
            return {
                ...call(slider),
                value: value?.unit === slider.unit ? value.volts : slider.value,
                valueRange,
            };
        }),
    };
}
