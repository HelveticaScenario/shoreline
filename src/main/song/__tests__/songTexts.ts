import * as fc from 'fast-check';

/** Track and const slots a random patch draws from. */
export const TRACKS = ['bass', 'lead', 'pad', 'arp'];
const CONSTS = ['kick', 'hat'];
export const NAMES = [...TRACKS, ...CONSTS];

export const slotText = (name: string, variant: number): string =>
    CONSTS.includes(name)
        ? `const ${name} = ${variant}`
        : variant % 3 === 2
          ? `${name}: $saw('c${variant}')\n  .lpf(${variant * 100})`
          : `${name}: $saw('c${variant}')`;

/** A patch of some of the slots, in any order, apart by assorted separators. */
export const textArb = fc
    .tuple(
        fc.shuffledSubarray(NAMES),
        fc.array(fc.integer({ max: 6, min: 1 }), {
            maxLength: NAMES.length,
            minLength: NAMES.length,
        }),
        fc.array(fc.constantFrom('\n', '\n\n', '\n// note\n', ';\n'), {
            maxLength: NAMES.length,
            minLength: NAMES.length,
        }),
    )
    .map(([names, variants, seps]) =>
        names.map((name, i) => slotText(name, variants[i]) + seps[i]).join(''),
    );
