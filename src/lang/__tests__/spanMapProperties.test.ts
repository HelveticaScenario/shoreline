import { describe, expect, test } from 'vitest';
import { DIAGNOSTIC_CODES, parseShoreline } from '../index';
import { GUIDE_EXAMPLES, MODULE_EXAMPLES, OTHER_EXAMPLES } from './docExamples';
import { randomPatch, seededRandom } from './randomPatch';
import {
    expectExpressionsRoundTrip,
    expectNamesRoundTrip,
    expectSoundSegments,
    lowerParsed,
    type LowerMode,
} from './spanMapChecks';

const MODES: readonly LowerMode[] = ['check', 'runtime'];

/** Every example in the docs, but any with a part left out. */
const DOCS_EXAMPLES = [
    ...MODULE_EXAMPLES,
    ...OTHER_EXAMPLES,
    ...GUIDE_EXAMPLES,
].filter((code) => !code.includes('{ ... }'));

/** Checks the map of `source` in both modes, and counts the names in it. */
function checkMap(source: string): number {
    const parsed = parseShoreline(source, { cache: false });
    let names = 0;
    for (const mode of MODES) {
        const lowered = lowerParsed(parsed, mode);
        // A pattern in plain quotes is lowered as the pattern it stands for.
        const error = lowered.validation.diagnostics.find(
            ({ code }) => code !== DIAGNOSTIC_CODES.PATTERN_QUOTE,
        );
        if (error) {
            expect.unreachable(`${error.message}\n\n${source}`);
        }
        const [broken] = parseShoreline(lowered.code, {
            cache: false,
        }).diagnostics;
        if (broken) {
            expect.unreachable(`${broken.message}\n\n${lowered.code}`);
        }
        expectSoundSegments(lowered, source);
        if (mode === 'check') {
            names += expectNamesRoundTrip(parsed, lowered);
            expectExpressionsRoundTrip(parsed, lowered);
        } else if (lowered.validation.diagnostics.length === 0) {
            // A run declares its names apart from where the patch does, and
            // leaves out a slot with an error.
            expectExpressionsRoundTrip(parsed, lowered);
        }
    }
    return names;
}

describe(
    'the map from a patch to its lowered text',
    { timeout: 60_000 },
    () => {
        test('is sound and reversible for every docs example', () => {
            let names = 0;
            for (const source of DOCS_EXAMPLES) {
                names += checkMap(source);
            }
            expect(names).toBeGreaterThan(0);
        });

        test('is sound and reversible for 1,000 random patches', () => {
            const random = seededRandom(1);
            for (let i = 0; i < 1000; i++) {
                checkMap(randomPatch(random));
            }
        });

        test('is sound however a docs example is cut short', () => {
            const random = seededRandom(2);
            for (const example of DOCS_EXAMPLES) {
                const source = example.slice(0, random(example.length));
                const parsed = parseShoreline(source, { cache: false });
                for (const mode of MODES) {
                    expectSoundSegments(lowerParsed(parsed, mode), source);
                }
            }
        });
    },
);
