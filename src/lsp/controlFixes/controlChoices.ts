/**
 * Which control call to offer for a module param, from its schema metadata.
 *
 * The param's `paramType` picks the control: `gate` params get a
 * `$toggleBtn` or momentary `$btn`, `trig` params a `$btn`, `audio` params
 * none, and everything else a `$slider`. A `control` slider spans the param's
 * control range. A slider for a `pitch` param travels in notes and one for a
 * `frequency` param in hz; wrapping an existing note or hz literal keeps the
 * literal's unit. An added slider starts at the param's default, so a pitch
 * default between notes gets an hz slider. Unit sliders span two octaves
 * either side of their value, within the param's usable range.
 */
import {
    formatHzLiteral,
    hzToVolts,
    parseSliderValue,
    tryParseSliderValue,
    voltsToHz,
    voltsToNoteName,
} from '../../shared/dsl/sliderUnits';
import { numberText, quoteText } from '@shoreline/lang';

/** The schema metadata a control is built from. */
export interface ParamSpec {
    paramType: string;
    defaultValue: number;
    /** Usable range; either side may be open. */
    minValue?: number;
    maxValue?: number;
    /** Slider span; set on every `control` param. */
    controlMin?: number;
    controlMax?: number;
}

/** A literal param value a control can take over. */
export interface ParamLiteral {
    text: string;
    value: number | string;
}

export interface ControlChoice {
    title: string;
    /** The control call, e.g. `$slider('freq', 'a3', 'a1', 'a5')`, with
     *  generated strings in the configured quote. */
    text: string;
    /** The choice to apply by default when several are offered. */
    preferred: boolean;
}

/** Octaves a unit slider spans either side of its value. */
const UNIT_SPAN_OCTAVES = 2;

/** How far, in volts, an added slider may start from the param's default: a
 *  tenth of a cent, which no one can hear. */
const DEFAULT_TOLERANCE = 1 / 12000;

/** Gate-detection high threshold: a literal at or above it reads as on. */
const GATE_HIGH_THRESHOLD = 1;

/** Controls that can replace `literal` as the value of param `name`. The
 *  literal is kept as written; generated strings use `quote`. */
export function wrapChoices(
    name: string,
    literal: ParamLiteral,
    spec: ParamSpec,
    label: (base: string) => string,
    quote: string,
): ControlChoice[] {
    const q = (text: string) => quoteText(text, quote);
    if (typeof literal.value === 'string') {
        const parsed = tryParseSliderValue(literal.value);
        if (!parsed || parsed.unit === 'number') {
            return [];
        }
        const unitName = parsed.unit === 'note' ? 'a note' : 'an hz';
        return [
            {
                preferred: true,
                text: unitSlider(
                    q(label(name)),
                    parsed.unit,
                    literal.text,
                    parsed.volts,
                    spec,
                    quote,
                ),
                title: `Wrap '${name}' in ${unitName} $slider`,
            },
        ];
    }
    switch (spec.paramType) {
        case 'audio':
            return [];
        case 'gate':
            return [
                {
                    preferred: true,
                    text: toggleBtn(
                        q(label(name)),
                        literal.value >= GATE_HIGH_THRESHOLD,
                    ),
                    title: `Replace '${name}' with $toggleBtn`,
                },
                {
                    preferred: false,
                    text: btn(q(label(name))),
                    title: `Replace '${name}' with $btn`,
                },
            ];
        case 'trig':
            return [
                {
                    preferred: true,
                    text: btn(q(label(name))),
                    title: `Replace '${name}' with $btn`,
                },
            ];
        default:
            return [
                {
                    preferred: true,
                    text: numberSlider(
                        q(label(name)),
                        literal.text,
                        literal.value,
                        spec,
                    ),
                    title: `Wrap '${name}' in $slider`,
                },
            ];
    }
}

/** Controls for param `name` where the call does not set it yet, with
 *  generated strings in `quote`. */
export function addChoices(
    name: string,
    spec: ParamSpec,
    label: (base: string) => string,
    quote: string,
): ControlChoice[] {
    const q = (text: string) => quoteText(text, quote);
    const add = (what: string, text: string, preferred = false) => ({
        preferred,
        text,
        title: `Add ${what} for '${name}'`,
    });
    const hzSlider = () => {
        const hz = hzNear(spec.defaultValue);
        return [
            add(
                'hz slider',
                unitSlider(
                    q(label(name)),
                    'hz',
                    q(formatHzLiteral(hz)),
                    hzToVolts(hz),
                    spec,
                    quote,
                ),
            ),
        ];
    };
    switch (spec.paramType) {
        case 'audio':
            return [];
        case 'pitch': {
            const note = voltsToNoteName(spec.defaultValue);
            const volts = parseSliderValue(note).volts;
            if (Math.abs(volts - spec.defaultValue) > DEFAULT_TOLERANCE) {
                return hzSlider();
            }
            return [
                add(
                    'note slider',
                    unitSlider(
                        q(label(name)),
                        'note',
                        q(note),
                        volts,
                        spec,
                        quote,
                    ),
                ),
            ];
        }
        case 'frequency':
            return hzSlider();
        case 'gate':
            return [
                add('button', btn(q(label(name)))),
                add('toggle', toggleBtn(q(label(name)), false)),
            ];
        case 'trig':
            return [add('button', btn(q(label(name))))];
        default:
            return [
                add(
                    'slider',
                    numberSlider(
                        q(label(name)),
                        numberText(spec.defaultValue),
                        spec.defaultValue,
                        spec,
                    ),
                ),
            ];
    }
}

/** The hz value with the fewest significant figures that is within
 *  DEFAULT_TOLERANCE of `volts`. */
function hzNear(volts: number): number {
    const exact = voltsToHz(volts);
    for (let digits = 2; digits < 6; digits++) {
        const hz = Number(exact.toPrecision(digits));
        if (Math.abs(hzToVolts(hz) - volts) <= DEFAULT_TOLERANCE) {
            return hz;
        }
    }
    return exact;
}

/** The one control adding every unset param gives param `name`: a toggle
 *  for a gate, otherwise its only add choice. Null for a param no control
 *  drives. */
export function addAllChoice(
    name: string,
    spec: ParamSpec,
    label: (base: string) => string,
    quote: string,
): ControlChoice | null {
    if (spec.paramType === 'gate') {
        return {
            preferred: false,
            text: toggleBtn(quoteText(label(name), quote), false),
            title: `Add toggle for '${name}'`,
        };
    }
    return addChoices(name, spec, label, quote)[0] ?? null;
}

/** A volts slider over the control range, widened to include the value; a
 *  param without one (pitch, frequency) spans octaves around the value.
 *  `label` and the value arrive as source text. */
function numberSlider(
    label: string,
    valueText: string,
    value: number,
    spec: ParamSpec,
): string {
    const [lo, hi] =
        spec.controlMin !== undefined && spec.controlMax !== undefined
            ? [spec.controlMin, spec.controlMax]
            : octaveSpan(value, spec);
    const min = numberText(Math.min(lo, value));
    const max = numberText(Math.max(hi, value));
    return `$slider(${label}, ${valueText}, ${min}, ${max})`;
}

/**
 * UNIT_SPAN_OCTAVES either side of `volts`. A side is clipped at a
 * usable-range limit only when the value lies within it, so a value past a
 * limit (e.g. an LFO-rate '1hz') still gets its full span.
 */
function octaveSpan(volts: number, spec: ParamSpec): [number, number] {
    const { minValue, maxValue } = spec;
    const lo =
        minValue !== undefined && volts >= minValue
            ? Math.max(volts - UNIT_SPAN_OCTAVES, minValue)
            : volts - UNIT_SPAN_OCTAVES;
    const hi =
        maxValue !== undefined && volts <= maxValue
            ? Math.min(volts + UNIT_SPAN_OCTAVES, maxValue)
            : volts + UNIT_SPAN_OCTAVES;
    return [lo, hi];
}

/** A note or hz slider over the octave span around `volts`. */
function unitSlider(
    label: string,
    unit: 'note' | 'hz',
    valueText: string,
    volts: number,
    spec: ParamSpec,
    quote: string,
): string {
    const [lo, hi] = octaveSpan(volts, spec);
    const bound = (v: number) =>
        quoteText(
            unit === 'note'
                ? voltsToNoteName(v)
                : formatHzLiteral(voltsToHz(v)),
            quote,
        );
    return `$slider(${label}, ${valueText}, ${bound(lo)}, ${bound(hi)})`;
}

function btn(label: string): string {
    return `$btn(${label})`;
}

function toggleBtn(label: string, initial: boolean): string {
    return `$toggleBtn(${label}, ${String(initial)})`;
}
