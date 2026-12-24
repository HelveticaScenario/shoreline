import { describe, expect, it } from 'vitest';
import { ReadableText } from '../readable';
import { parses, typeInPatch } from '../typing';
import { Random, seeds } from './random';

const START = "a: $f(1, 2)\nb: $saw('c2').lpf(800)\nmine: 0\nc: 1 + x\n";
const KEYS = '()[]{}\'"`,.:;=+-*/?_ $#x1'.split('');

/** Replaces `search` in the text, as `author`. */
function replace(
    text: ReadableText,
    author: string,
    search: string,
    by: string,
): void {
    expect(text.text).toContain(search);
    text.edit(text.text.replace(search, by), author);
}

describe('text that several performers write', () => {
    it('reads as it did where it does not parse, and as written elsewhere', () => {
        const text = new ReadableText(START, 'host');
        replace(text, 'ana', '1, 2', '1 2');
        replace(text, 'fred', '800', '400');
        replace(text, 'ben', '1 + x', '1 x');
        expect(text.readable).toBe(START.replace('800', '400'));
        expect(text.broken).toMatchObject([
            { author: 'ana', line: 1 },
            { author: 'ben', line: 4 },
        ]);
        expect(text.completion).toBeNull();
        replace(text, 'ana', '1 2', '1 * 2');
        expect(text.broken).toMatchObject([{ author: 'ben', line: 4 }]);
        expect(text.readable).toContain('a: $f(1 * 2)');
    });

    it('is completed where only an ending is missing', () => {
        const text = new ReadableText(START, 'host');
        replace(text, 'ana', '2)', '2');
        replace(text, 'ben', '+ x', '+');
        expect(text.readable).toContain('a: $f(1, 2)\n');
        expect(text.readable).toContain('c: 1 +_\n');
        for (const author of ['ana', 'ben']) {
            const { author: whose, edit } = text.completion!;
            expect(whose).toBe(author);
            const { from, text: added, to } = edit;
            const { text: written } = text;
            text.edit(
                written.slice(0, from) + added + written.slice(to),
                whose,
            );
        }
        expect(text.broken).toEqual([]);
        expect(text.text).toBe(text.readable);
    });

    it('stops everyone who wrote in code that does not parse', () => {
        const text = new ReadableText(START, 'host');
        replace(text, 'ana', '1 + x', '1 x');
        replace(text, 'ben', '1 x', '1 y x');
        expect(text.broken.map(({ author }) => author)).toEqual(['ana', 'ben']);
        replace(text, 'fred', 'x', 'z');
        expect(text.readable).toContain('c: 1 + z\n');
    });

    it('never holds or loses the edits of someone whose code parses', () => {
        for (const seed of seeds(25)) {
            const random = new Random(seed);
            const text = new ReadableText(START, 'host');
            let mine = '0';
            for (let k = 0; k < 50; k += 1) {
                const label = `seed ${seed} step ${k}: ${text.text}`;
                const { text: now } = text;
                if (random.chance(0.2)) {
                    const next = `${random.below(900)}`;
                    replace(text, 'me', `mine: ${mine}\n`, `mine: ${next}\n`);
                    mine = next;
                } else {
                    const name = random.pick(['a', 'b', 'c']);
                    const start = now.search(new RegExp(`^${name}: `, 'm')) + 3;
                    const end = now.indexOf('\n', start);
                    const at = start + random.below(end - start + 1);
                    const isCut = random.chance(0.3) && at < end;
                    const key = isCut ? '' : random.pick(KEYS);
                    const edit = { from: at, text: key, to: at + +isCut };
                    text.edit(typeInPatch(now, edit)!.text, name);
                }
                expect(parses(text.readable), label).toBe(true);
                expect(text.readable, label).toContain(`\nmine: ${mine}\n`);
                const holders = text.broken.map(({ author }) => author);
                expect(holders, label).not.toContain('me');
                expect(text.broken.length === 0, label).toBe(parses(text.text));
            }
        }
    });
});
