import { describe, expect, test, vi } from 'vitest';

import { realTextModel } from './realTextModel';
import { EditGesture } from '../editGesture';
import { applySliderChange } from '../sliderChange';

const SLIDER = {
    callStart: 0,
    group: [],
    label: 'cutoff',
    max: 1,
    min: 0,
    unit: 'number' as const,
};

const SOURCE = "$slider('cutoff', 0.5, 0, 1);\n";

/** Set `slider` in `source` to `volts`; the code and the volts written. */
function changed(
    source: string,
    slider: Parameters<typeof applySliderChange>[0],
    volts: number,
    shown: Parameters<typeof applySliderChange>[1] = [slider],
) {
    const { model, text } = realTextModel(source);
    const written = applySliderChange(
        slider,
        shown,
        volts,
        null,
        new EditGesture(model),
        vi.fn(),
    );
    return { text: text(), written };
}

describe('applySliderChange', () => {
    test('a live slider updates both the engine and the code', () => {
        const { model, text } = realTextModel(SOURCE);
        const setModuleParam = vi.fn();

        applySliderChange(
            SLIDER,
            [SLIDER],
            0.75,
            'signal-1',
            new EditGesture(model),
            setModuleParam,
        );

        expect(setModuleParam).toHaveBeenCalledExactlyOnceWith(
            'signal-1',
            '_smoothControl',
            // The whole params: a live edit replaces them.
            { max: 1, min: 0, value: 0.75 },
        );
        expect(text()).toBe("$slider('cutoff', 0.75, 0, 1);\n");
    });

    test('a slider not in the running patch edits the code but leaves the engine alone', () => {
        const { model, text } = realTextModel(SOURCE);
        const setModuleParam = vi.fn();

        applySliderChange(
            SLIDER,
            [SLIDER],
            0.75,
            null,
            new EditGesture(model),
            setModuleParam,
        );

        expect(setModuleParam).not.toHaveBeenCalled();
        expect(text()).toBe("$slider('cutoff', 0.75, 0, 1);\n");
    });

    test('updates the engine even when no editor model is available', () => {
        const setModuleParam = vi.fn();

        applySliderChange(
            SLIDER,
            [SLIDER],
            0.25,
            'signal-1',
            null,
            setModuleParam,
        );

        expect(setModuleParam).toHaveBeenCalledWith(
            'signal-1',
            '_smoothControl',
            { max: 1, min: 0, value: 0.25 },
        );
    });

    test('the engine receives exactly the value the rewritten literal parses to', () => {
        const { model } = realTextModel(SOURCE);
        const setModuleParam = vi.fn();

        const written = applySliderChange(
            SLIDER,
            [SLIDER],
            1 / 3,
            'signal-1',
            new EditGesture(model),
            setModuleParam,
        );

        expect(written).toBe(0.333333);
        expect(setModuleParam.mock.calls[0][2]).toEqual({
            max: 1,
            min: 0,
            value: 0.333333,
        });
    });

    test.each(["'", '"', '`'])(
        'writes a frequency back as hertz, in the quote %s it had',
        (q) => {
            // 0 V/Oct is C4.
            expect(
                changed(
                    `$slider(${q}pitch${q}, ${q}440hz${q}, ${q}55hz${q}, ${q}1760hz${q});`,
                    { ...SLIDER, label: 'pitch', unit: 'hz' },
                    0,
                ).text,
            ).toBe(
                `$slider(${q}pitch${q}, ${q}261.626hz${q}, ${q}55hz${q}, ${q}1760hz${q});`,
            );
        },
    );

    test('writes a note back as the nearest note name', () => {
        expect(
            changed(
                `$slider('root', 'c4', 'c2', 'c6');`,
                { ...SLIDER, label: 'root', unit: 'note' },
                9 / 12 + 0.01,
            ),
        ).toEqual({
            text: `$slider('root', 'a4', 'c2', 'c6');`,
            written: 9 / 12,
        });
    });

    test('finds the slider by its groups as well as its label', () => {
        // Two groups each hold a 'cutoff'; only the one asked for is rewritten.
        const source =
            "$slider('cutoff', 1, 0, 2, $cGroup('A'));\n" +
            "$slider('cutoff', 1, 0, 2, $cGroup('B'));\n";
        expect(
            changed(source, { ...SLIDER, group: ['B'], max: 2 }, 1.5).text,
        ).toBe(
            source.replace("1, 0, 2, $cGroup('B')", "1.5, 0, 2, $cGroup('B')"),
        );
    });

    test('finds a slider whose label was just edited by its place', () => {
        expect(
            changed(
                "$slider('cut', 1, 0, 2);\n$slider('q', 1, 0, 2);",
                { ...SLIDER, label: 'cutoff' },
                1.5,
            ).text,
        ).toBe("$slider('cut', 1.5, 0, 2);\n$slider('q', 1, 0, 2);");
    });

    test('leaves alone another shown slider that has its place', () => {
        const source = "$slider('q', 1, 0, 2);";
        const other = { ...SLIDER, callStart: 24, label: 'q' };
        expect(changed(source, SLIDER, 1.5, [SLIDER, other]).text).toBe(source);
    });

    test('finds a slider that code typed above it has just moved', () => {
        expect(changed(`// a line\n${SOURCE}`, SLIDER, 0.75).text).toBe(
            "// a line\n$slider('cutoff', 0.75, 0, 1);\n",
        );
    });

    test('keeps the parentheses around a value', () => {
        expect(changed("$slider('cutoff', (0.5), 0, 1);", SLIDER, 1).text).toBe(
            "$slider('cutoff', (1), 0, 1);",
        );
    });

    test('leaves a slider whose arguments are mid-edit alone', () => {
        const source = "$slider('cutoff', 0.5 + , 0, 1);";
        expect(changed(source, SLIDER, 0.75).text).toBe(source);
    });
});
