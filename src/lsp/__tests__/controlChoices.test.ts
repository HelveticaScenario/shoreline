import { describe, expect, test } from 'vitest';
import schemasJson from '../../../crates/modular/schemas.json';
import { parseSliderValue } from '../../shared/dsl/sliderUnits';
import { addChoices, type ParamSpec } from '../controlFixes/controlChoices';

/** A tenth of a cent, in volts. */
const TENTH_CENT = 1 / 12000;

/** Every pitch and frequency param in the schemas that declares a default. */
function unitDefaults(): [string, ParamSpec][] {
    const found: [string, ParamSpec][] = [];
    const walk = (node: unknown, module: string) => {
        if (Array.isArray(node)) {
            node.forEach((child) => walk(child, module));
        } else if (node && typeof node === 'object') {
            const record = node as Record<string, unknown>;
            const name = typeof record.name === 'string' ? record.name : module;
            const meta = record['x-signal'] as ParamSpec | undefined;
            if (
                meta &&
                (meta.paramType === 'pitch' ||
                    meta.paramType === 'frequency') &&
                meta.defaultValue !== undefined
            ) {
                found.push([`${name} ${meta.defaultValue}`, meta]);
            }
            Object.values(record).forEach((child) => walk(child, name));
        }
    };
    walk(schemasJson, '');
    return found;
}

/** The value an added control starts at, in volts. */
function startVolts(text: string): number {
    const value = /^\$slider\('[^']*', '([^']*)'/.exec(text)![1];
    return parseSliderValue(value).volts;
}

const add = (spec: ParamSpec) =>
    addChoices('freq', spec, (base) => base, "'").map(({ text, title }) => ({
        text,
        title,
    }));

describe('an added unit slider', () => {
    test.each(unitDefaults())('starts at the default of %s', (_name, spec) => {
        const [choice] = add(spec);
        expect(
            Math.abs(startVolts(choice.text) - spec.defaultValue),
        ).toBeLessThanOrEqual(TENTH_CENT);
    });

    test('is a note slider for a default on a note', () => {
        expect(add({ defaultValue: 13 / 12, paramType: 'pitch' })).toEqual([
            {
                text: `$slider('freq', 'c#5', 'c#3', 'c#7')`,
                title: `Add note slider for 'freq'`,
            },
        ]);
    });

    test('is an hz slider for a pitch between notes', () => {
        expect(add({ defaultValue: 1.0454, paramType: 'pitch' })).toEqual([
            {
                text: `$slider('freq', '540hz', '135hz', '2160hz')`,
                title: `Add hz slider for 'freq'`,
            },
        ]);
    });

    test('writes a frequency as short as it can stay at its default', () => {
        expect(add({ defaultValue: 0, paramType: 'frequency' })).toEqual([
            {
                text: `$slider('freq', '261.63hz', '65.4075hz', '1046.52hz')`,
                title: `Add hz slider for 'freq'`,
            },
        ]);
    });
});
