import { describe, expect, it } from 'vitest';
import { parseShoreline } from '@shoreline/lang';
import { holds, specOf } from '../kinds';
import { parsePatch } from '../parser';
import { isLive, printPatch } from '../print';
import { isEmpty, keyOf, type Syntax, walk } from '../syntax';
import { PATCHES } from './patches';
import { Random, seeds } from './random';

const SCRAPS =
    '( ) [ ] { } , . : ; = := => ? + - ** ?? && ... \' " ` ${ \\ // /* */ _ $ @ # if let const return 0 1. .5 é \n \n\n x $saw( .lpf('.split(
        / (?! )/,
    );

/** Checks that `source` reads as a tree that writes as valid code. */
function checkReads(source: string): void {
    const { patch } = parsePatch(source);
    const text = printPatch(patch);
    const again = parsePatch(text);
    const label = JSON.stringify(source).slice(-400);
    expect(again.dropped, label).toEqual([]);
    expect(again.gaps, label).toBe(0);
    expect(keyOf(live(again.patch)), label).toBe(keyOf(live(patch)));
    const rewritten = printPatch(again.patch);
    expect(keyOf(parsePatch(rewritten).patch), label).toBe(keyOf(again.patch));
    for (const { kind, value } of walk(patch)) {
        expect(value === '' || holds(kind, value), `${label} ${kind}`).toBe(
            true,
        );
    }
}

/** The code of a patch that is on, without chains of no steps. */
function live(syntax: Syntax): Syntax {
    const slots = Object.fromEntries(
        Object.entries(syntax.slots).map(([slot, children]) => [
            slot,
            children
                .filter(isLive)
                .map(live)
                .filter((child) => !isEmpty(child)),
        ]),
    );
    const [head] = slots.head ?? [];
    return head && slots.steps.length === 0 ? head : { ...syntax, slots };
}

/** The patch with every hole and nameless node filled, as a run would be. */
function filled(syntax: Syntax): Syntax {
    const slots = Object.fromEntries(
        Object.entries(syntax.slots).map(([slot, children]) => {
            const { arity } = specOf(syntax.kind).slots[slot];
            const kept = children.map(filled);
            return [slot, arity === 'one' && kept.length === 0 ? [ZERO] : kept];
        }),
    );
    const isNameless = syntax.value === '' && !holds(syntax.kind, '');
    return { ...syntax, slots, value: isNameless ? 'x' : syntax.value };
}
const ZERO: Syntax = {
    gap: false,
    kind: 'num',
    off: false,
    slots: {},
    value: '0',
};

describe('any text is a patch', () => {
    it('reads every patch whole', () => {
        for (const source of PATCHES) {
            const { dropped, gaps, patch } = parsePatch(source);
            expect(dropped).toEqual([]);
            expect(gaps).toBe(0);
            expect(printPatch(patch)).toBe(source);
        }
    });

    it('reads a patch cut off at any character', () => {
        for (const source of PATCHES) {
            for (let i = 0; i < source.length; i += 1) {
                checkReads(source.slice(0, i));
            }
        }
    });

    it('reads mangled patches, and what they compile to parses', () => {
        for (const seed of seeds(2000)) {
            const random = new Random(seed);
            let source = random.pick(PATCHES);
            const from = random.below(source.length);
            source = source.slice(from, from + 20 + random.below(300));
            for (let n = random.below(8); n >= 0; n -= 1) {
                const at = random.below(source.length + 1);
                const cut = random.chance(0.5) ? random.below(12) : 0;
                const added = random.chance(0.7) ? random.pick(SCRAPS) : '';
                source = source.slice(0, at) + added + source.slice(at + cut);
            }
            checkReads(source);
            const run = printPatch(
                filled(parsePatch(source).patch),
                'shoreline',
            );
            const { broken } = parseShoreline(run, { cache: false });
            expect(
                broken,
                `${seed}: ${JSON.stringify(source)}\n${run}`,
            ).toEqual([]);
        }
    });
});
