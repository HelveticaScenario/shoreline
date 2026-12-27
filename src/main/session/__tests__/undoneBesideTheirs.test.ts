import { describe, expect, it } from 'vitest';
import {
    ANN_REDOES,
    ANN_UNDOES,
    begin,
    BEN_UNDOES,
    type Edit,
    endEach,
    makeAll,
    sim,
    type Undo,
} from './undoneSteps';

endEach();

describe.each([
    ['typed', true],
    ['pasted', false],
])('undoing beside what others wrote in code that is %s', (_, isTyped) => {
    const all = (steps: readonly (Edit | Undo)[]) => makeAll(steps, isTyped);
    /** Makes steps of Ann's with a pause after each, and then what Ben writes. */
    const makeApart = (steps: readonly Edit[], theirs: readonly Edit[]) => {
        for (const step of steps) {
            all([step]);
            sim.peer('ann').undo.stopCapturing();
        }
        all(theirs);
    };
    const undone = (step: Undo = ANN_UNDOES) => {
        all([step]);
        return sim.docText();
    };

    it('leaves only the number that they wrote in as it is', async () => {
        const text = (notes: string, cutoff: number, note: string) =>
            `a: $saw('${notes}', { fm: 250 }).lpf(${cutoff})\nb: $sine('${note}')\n`;
        await begin("a: $saw('c2', { fm: 2 }).lpf(100)\nb: $sine('c3')\n");
        makeApart(
            [
                ['ann', "'c|3|'", '4'],
                ['ann', 'lpf(|100|)', '200'],
                ['ann', "'c2||'", ' d2'],
                ['ann', 'fm: 2||', '5'],
            ],
            [['ben', 'fm: 25||', '0']],
        );
        expect(undone()).toBe(text('c2', 200, 'c4'));
        expect(undone()).toBe(text('c2', 100, 'c4'));
        expect(undone()).toBe(text('c2', 100, 'c3'));
        expect(undone(ANN_REDOES)).toBe(text('c2', 100, 'c4'));
        expect(undone(ANN_REDOES)).toBe(text('c2', 200, 'c4'));
        expect(undone(ANN_REDOES)).toBe(text('c2 d2', 200, 'c4'));
    });

    it.each<
        [playing: string, steps: readonly Edit[], theirs: Edit[], text: string]
    >([
        [
            "a: $saw('c2', { fm: 400 })\n",
            [
                ['ann', 'fm: |400|', ''],
                ['ann', 'fm: ||', '25'],
            ],
            [
                ['ben', '25||', ')'],
                ['ben', 'fm: ||', '$sine('],
            ],
            "a: $saw('c2', { fm: $sine(400) })\n",
        ],
        [
            'const x = $sine(11)\n',
            [
                ['ann', '|$sine(11)|', ''],
                ['ann', 'x = ||', "$tri('a2')"],
            ],
            [
                ['ben', "'a2')||", ')'],
                ['ben', 'x = ||', '$abs('],
            ],
            'const x = $abs($sine(11))\n',
        ],
        [
            "a: $saw('c2 e2')\n",
            [
                ['ann', "'|c2|", ''],
                ['ann', "'|| e2", 'd3'],
            ],
            [['ben', 'd3||', '*2']],
            "a: $saw('c2*2 e2')\n",
        ],
        [
            'a: $mix([1, 2])\n',
            [
                ['ann', '1, |2|', ''],
                ['ann', '1, ||', '5'],
            ],
            [['ben', '5||', ', 7']],
            'a: $mix([1, 2, 7])\n',
        ],
        [
            "c: $tri('g2')\n",
            [
                ['ann', "|$tri('g2')|", ''],
                ['ann', 'c: ||', "$pulse('a1')"],
            ],
            [['ben', "'a1')||", '.hpf(702)']],
            "c: $tri('g2').hpf(702)\n",
        ],
        [
            "a: $saw('c2', { fm: 12, sync: 3 })\n",
            [
                ['ann', 'sync: |3|', ''],
                ['ann', 'sync: ||', '5'],
            ],
            [['ben', 'sync: 5||', ', shape: 2']],
            "a: $saw('c2', { fm: 12, sync: 3, shape: 2 })\n",
        ],
    ])(
        'gives back what was deleted a step before in %s',
        async (playing, steps, theirs, text) => {
            await begin(playing);
            makeApart(steps, theirs);
            const live = sim.docText();
            expect(undone()).toBe(text);
            expect(undone(ANN_REDOES)).toBe(live);
            expect(undone()).toBe(text);
        },
    );

    it('takes all marks off a track, or none while it cannot play', async () => {
        const lead = "lead: $saw('c3')\n    .lpf(400)\n    .amp(3)\n";
        await begin(`${lead}bass: $tri('a2')\n`);
        all([
            ['ann', '||lead', '// '],
            ['ann', '||    .lpf', '// '],
            ['ann', '||    .amp', '// '],
            ['ben', "|c3'|", ''],
        ]);
        const live = sim.docText();
        expect(undone()).toBe(live);
        all([['ben', "$saw('||", "d3'"]]);
        expect(undone()).toBe(`${lead.replace('c3', 'd3')}bass: $tri('a2')\n`);
    });

    it.each<[what: string, steps: readonly (Edit | Undo)[], text: string]>([
        [
            'a method on a module that they replaced',
            [
                ['ben', "'g2')||", '.hpf(702)'],
                ['ann', "|$tri('g2')|", "$pulse('a1')"],
                BEN_UNDOES,
            ],
            "c: $pulse('a1')\n",
        ],
        [
            'a method on a module that they brought back',
            [
                ['ann', "|$tri('g2')|", "$pulse('a1')"],
                ['ben', "'a1')||", '.hpf(702)'],
                ANN_UNDOES,
                BEN_UNDOES,
            ],
            "c: $tri('g2')\n",
        ],
        [
            'a method that they put another before',
            [
                ['ben', "'g2')||", '.hpf(702)'],
                ['ann', "'g2')||", '.lpf(300)'],
                BEN_UNDOES,
            ],
            "c: $tri('g2').lpf(300)\n",
        ],
        [
            'a note beside one that they changed, with its space',
            [['ben', "'g2||", ' d3'], ['ann', "'|g2|", 'a1'], BEN_UNDOES],
            "c: $tri('a1')\n",
        ],
    ])('takes out %s', async (__, steps, text) => {
        await begin("c: $tri('g2')\n");
        all(steps);
        expect(sim.docText()).toBe(text);
    });
});

it('gives back a method that was deleted and typed anew key by key', async () => {
    await begin("c: $tri('g2').amp(3)\n");
    makeAll([['ann', '.am|p(3)|', '']], true);
    sim.peer('ann').undo.stopCapturing();
    makeAll(
        [
            ['ann', '.|am|', ''],
            ['ann', "'g2').||", 'lpf(400)'],
            ['ben', 'lpf(400)||', '.hpf(702)'],
            ANN_UNDOES,
        ],
        true,
    );
    expect(sim.docText()).toBe("c: $tri('g2').amp(3).hpf(702)\n");
});
