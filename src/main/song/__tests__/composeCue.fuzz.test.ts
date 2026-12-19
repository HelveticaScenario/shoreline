import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { composeCue, slotTextsOf } from '../composeCue';
import { fuzzOptions } from './fuzzRuns';
import { NAMES, textArb } from './songTexts';

const names = (text: string) => [...slotTextsOf(text).keys()];

describe('composeCue', () => {
    test('a whole ref sets each attached slot to the node’s or takes it out; the rest stays', async () => {
        await fc.assert(
            fc.property(
                textArb,
                textArb,
                fc.subarray(NAMES),
                (base, node, attachedList) => {
                    const attached = new Set(attachedList);
                    const composed = composeCue(
                        base,
                        'drop',
                        (name) => (name === 'drop' ? node : null),
                        attached,
                    );
                    expect(composed.failures).toEqual([]);
                    const after = slotTextsOf(composed.source);
                    const before = slotTextsOf(base);
                    const nodeTexts = slotTextsOf(node);
                    for (const name of NAMES) {
                        const want = attached.has(name)
                            ? nodeTexts.get(name)
                            : before.get(name);
                        expect(after.get(name)).toBe(want);
                    }
                    // The slots the cue leaves keep their order.
                    const kept = names(base).filter((n) => !attached.has(n));
                    expect(
                        names(composed.source).filter((n) => !attached.has(n)),
                    ).toEqual(kept);
                    if (attached.size === 0) {
                        expect(composed.source).toBe(base);
                    }
                },
            ),
            fuzzOptions(150),
        );
    });

    test('a map sets only its attached keys, each from its own node', async () => {
        await fc.assert(
            fc.property(
                textArb,
                fc.dictionary(fc.constantFrom(...NAMES), textArb, {
                    maxKeys: 3,
                }),
                fc.subarray(NAMES),
                (base, picks, attachedList) => {
                    const attached = new Set(attachedList);
                    const ref = Object.fromEntries(
                        Object.keys(picks).map((slot) => [slot, `n-${slot}`]),
                    );
                    const composed = composeCue(
                        base,
                        ref,
                        (name) => picks[name.slice(2)] ?? null,
                        attached,
                    );
                    expect(composed.failures).toEqual([]);
                    const after = slotTextsOf(composed.source);
                    const before = slotTextsOf(base);
                    for (const name of NAMES) {
                        const set = name in picks && attached.has(name);
                        expect(after.get(name)).toBe(
                            set
                                ? slotTextsOf(picks[name]).get(name)
                                : before.get(name),
                        );
                    }
                },
            ),
            fuzzOptions(150),
        );
    });

    test('an unknown ref, or a slot with nowhere to go, holds; the rest plays', () => {
        expect(
            composeCue("bass: $saw('c2')\n", 'gone', () => null, new Set()),
        ).toEqual({
            failures: [
                {
                    error: 'No scene or history node is named gone',
                    ref: 'gone',
                },
            ],
            source: "bass: $saw('c2')\n",
        });
        expect(
            composeCue(
                "bass: $saw('c2')\noops: $sine(\n",
                'drop',
                () => "pad: $sine('c4')\n",
                new Set(['pad']),
            ).failures,
        ).toMatchObject([{ ref: 'drop' }]);
    });

    test('a map entry that fails holds its slot while the others play', async () => {
        await fc.assert(
            fc.property(
                textArb,
                textArb,
                fc.subarray(NAMES, { minLength: 2 }),
                (base, node, keys) => {
                    const [broken, ...good] = keys;
                    const ref = Object.fromEntries([
                        [broken, 'typo'],
                        ...good.map((slot) => [slot, 'drop']),
                    ]);
                    const composed = composeCue(
                        base,
                        ref,
                        (name) => (name === 'drop' ? node : null),
                        new Set(keys),
                    );
                    expect(composed.failures).toEqual([
                        {
                            error: 'No scene or history node is named typo',
                            ref: 'typo',
                        },
                    ]);
                    const after = slotTextsOf(composed.source);
                    expect(after.get(broken)).toBe(
                        slotTextsOf(base).get(broken),
                    );
                    for (const slot of good) {
                        expect(after.get(slot)).toBe(
                            slotTextsOf(node).get(slot),
                        );
                    }
                },
            ),
            fuzzOptions(100),
        );
    });

    test('takes a slot out with its line, leaving the blank lines tidy', () => {
        const base =
            "bass: $saw('c2')\n\npad: $sine('c4')\n\nlead: $saw('c3')\n";
        const composed = composeCue(
            base,
            'x',
            () => "bass: $saw('c2')\n",
            new Set(['pad']),
        );
        expect(composed).toEqual({
            failures: [],
            source: "bass: $saw('c2')\n\nlead: $saw('c3')\n",
        });
    });
});
