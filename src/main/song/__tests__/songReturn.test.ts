import { describe, expect, test } from 'vitest';
import { runOfSource, SongReturn } from '../songReturn';

const TAKEN = "bass: $saw('c2')\n\nlead: $sine('c4')\n\npad: $tri('e3')\n";

describe("a song's return point", () => {
    test('hands back each slot it can over a base with a slot that does not parse', () => {
        const point = new SongReturn(runOfSource(TAKEN));
        const base = "lead: $sine('g4')\n\npad: $tri('a3')\n\nbroken: $saw(\n";
        expect(point.over(base, ['bass', 'lead', 'pad'])).toBe(
            "lead: $sine('c4')\n\npad: $tri('e3')\n\nbroken: $saw(\n",
        );
    });

    test('hands back every slot over a base that parses', () => {
        const point = new SongReturn(runOfSource(TAKEN));
        expect(
            point.over("lead: $sine('g4')\n\npad: $tri('a3')\n", [
                'bass',
                'lead',
            ]),
        ).toBe("bass: $saw('c2')\n\nlead: $sine('c4')\n\npad: $tri('a3')\n");
    });
});
