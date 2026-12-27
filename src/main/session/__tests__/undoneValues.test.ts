import { describe, expect, it } from 'vitest';
import {
    ANN_REDOES,
    ANN_UNDOES,
    bare,
    begin,
    BEN_REDOES,
    BEN_UNDOES,
    type Edit,
    endEach,
    makeAll,
    sim,
    type Undo,
} from './undoneSteps';

const OPTIONS = "a: $saw('c2', { fm: 1, sync: 2, shape: 3 })\n";

endEach();

describe.each([
    ['typed', true],
    ['pasted', false],
])('code that is %s', (_, isTyped) => {
    const all = (steps: readonly (Edit | Undo)[]) => makeAll(steps, isTyped);

    const MIX = 'a: $mix([1, 2])\nb: $noise()\n';
    it.each<
        [
            what: string,
            playing: string,
            steps: readonly (Edit | Undo)[],
            text: string,
        ]
    >([
        [
            'a value that they wrote over again, with more in the step',
            OPTIONS,
            [
                ['ben', "'c2'|, { fm: 1, sync: 2, shape: 3 }|", ''],
                ['ann', "'c2'||", ', { pw: 2 }'],
                ['ben', 'pw: |2|', '4'],
                ['ann', 'pw: |4|', '5'],
                BEN_UNDOES,
            ],
            "a: $saw('c2', { pw: 5, fm: 1, sync: 2, shape: 3 })",
        ],
        [
            'a value that someone else undid, redid and undid',
            OPTIONS,
            [
                ['ann', 'sync: |2|', '4'],
                ['ben', 'sync: |4|', '5'],
                BEN_UNDOES,
                BEN_REDOES,
                BEN_UNDOES,
                ANN_UNDOES,
            ],
            OPTIONS,
        ],
        [
            'a value before the last one that the step wrote over',
            OPTIONS,
            [
                ['ann', 'sync: |2|', '4'],
                ['ben', 'sync: |4|', '5'],
                ['ann', 'sync: |5|', '6'],
                ['ben', 'sync: |6|', '7'],
                BEN_UNDOES,
            ],
            "a: $saw('c2', { fm: 1, sync: 6, shape: 3 })\n",
        ],
        [
            'a value of theirs that both wrote over, one of them again',
            "a: $saw('c2')\nb: $mix([1, 2])\n",
            [
                ['ann', '|c2|', 'd2'],
                ['ben', '2]||', ', { mode: 2 }'],
                ['ben', "d2'||", ', { fm: 4 }'],
                ['ann', 'mode: |2|', '3'],
                ['ben', 'mode: |3|', '5'],
                BEN_UNDOES,
                ['ben', "d2'||", ', { fm: 4 }'],
                ['ben', 'mode: |3|', '5'],
                ANN_UNDOES,
            ],
            "a: $saw('c2', { fm: 4 })\nb: $mix([1, 2], { mode: 5 })\n",
        ],
        [
            'a module, with a comma of an option that is gone too',
            MIX,
            [
                ['ben', '2])||', '.lpf(1)'],
                ['ben', 'lpf(1||', ', { res: 2 }'],
                ['ann', 'res: 2||', ', drive: 3'],
                ['ben', '|res: 2, |', ''],
                ANN_UNDOES,
                BEN_UNDOES,
            ],
            MIX,
        ],
        [
            'a value that they changed in turns, in one step',
            OPTIONS,
            [
                ['ann', 'sync: |2|', '3'],
                ['ben', 'sync: |3|', '5'],
                ['ann', 'sync: |5|', '7'],
                ['ben', 'sync: |7|', '8'],
                ['ann', 'sync: |8|', '9'],
                ANN_UNDOES,
            ],
            "a: $saw('c2', { fm: 1, sync: 8, shape: 3 })\n",
        ],
        [
            'a number that they took a digit out of',
            MIX,
            [
                ['ann', '[|1|', '3'],
                ['ben', '2])||', '.lpf(71)'],
                ['ann', 'lpf(|7|', ''],
                ANN_UNDOES,
            ],
            'a: $mix([1, 2]).lpf(71)\nb: $noise()\n',
        ],
        [
            'a note that they took a digit out of',
            OPTIONS,
            [
                ['ann', '2||', ' e3'],
                ['ben', 'c2||', '.5'],
                ['ann', 'c|2|', ''],
                ANN_UNDOES,
            ],
            OPTIONS.replace('c2', 'c2.5'),
        ],
        [
            'a number that both wrote in',
            MIX,
            [['ann', '[|1|', '0.5'], ['ben', '0.5||', '5'], ANN_UNDOES],
            'a: $mix([0.55, 2])\nb: $noise()\n',
        ],
        [
            'a value that they wrote over once it was undone',
            MIX,
            [
                ['ann', '[|1|', '4'],
                ANN_UNDOES,
                ['ben', '[|1|', '7'],
                ANN_REDOES,
            ],
            'a: $mix([7, 2])\nb: $noise()\n',
        ],
        [
            'a module that they wrote a method behind',
            MIX,
            [
                ['ann', '[|1|', '$sine(3)'],
                ['ben', '$sine(3)||', '.range(0, 5)'],
                ANN_UNDOES,
            ],
            'a: $mix([$sine(3).range(0, 5), 2])\nb: $noise()\n',
        ],
    ])('leaves no part of %s', async (__, playing, steps, text) => {
        await begin(playing);
        all(steps);
        expect(bare(sim.docText())).toBe(bare(text));
    });

    it('leaves no part of an option that they redo without the rest', async () => {
        const patch = "a: $saw('c2')\n";
        await begin(patch);
        all([['ann', "'c2'||", ', { fm: 4, sync: 5 }']]);
        sim.peer('ann').undo.stopCapturing();
        all([
            ['ben', '|fm: 4, |', ''],
            ['ann', 'sync: |5|', '6'],
            ['ben', '{ |sync: 6| }', ''],
            BEN_UNDOES,
            ANN_UNDOES,
            BEN_REDOES,
            ANN_UNDOES,
        ]);
        expect(bare(sim.docText())).toBe(bare(patch));
    });

    it('redoes a value in front of options that they brought back', async () => {
        const patch = "a: $saw('c2')\nb: $sine('d2')\n";
        await begin(patch);
        all([['ben', "'c2'||", ', { fm: $sine(2) }']]);
        sim.peer('ben').undo.stopCapturing();
        all([
            ['ben', '|2|)', '3, { sync: 4 }'],
            ['ann', '{ |sync: 4| }', ''],
            BEN_UNDOES,
            ANN_UNDOES,
            BEN_REDOES,
        ]);
        expect(bare(sim.docText())).toBe(
            bare(
                "a: $saw('c2', { fm: $sine(3, { sync: 4 }) })\nb: $sine('d2')\n",
            ),
        );
    });

    it('leaves out a value of theirs that they undid', async () => {
        await begin('a: $mix([1, 2])\n');
        all([
            ['ann', '[||1', '3, '],
            ['ben', '[|3|, 1', '4'],
            ['ann', '|4, |1', ''],
            BEN_UNDOES,
            ANN_UNDOES,
        ]);
        expect(bare(sim.docText())).toBe(bare('a: $mix([3, 1, 2])\n'));
    });

    it('goes on to the step before where it would leave a number nobody wrote', async () => {
        await begin(MIX);
        all([['ann', '$|noise|', 'pink']]);
        sim.peer('ann').undo.stopCapturing();
        all([['ann', '|1|', '3'], ['ben', '[3||', '5'], ANN_UNDOES]);
        expect(sim.docText()).toBe('a: $mix([35, 2])\nb: $noise()\n');
        all([ANN_REDOES]);
        expect(sim.docText()).toBe('a: $mix([35, 2])\nb: $pink()\n');
    });

    it('takes a digit back once that leaves a number that somebody wrote', async () => {
        await begin(MIX);
        all([['ann', '$|noise|', 'pink']]);
        sim.peer('ann').undo.stopCapturing();
        all([['ann', '[1||', '2'], ['ben', '[12||', '3'], ANN_UNDOES]);
        expect(sim.docText()).toBe('a: $mix([123, 2])\nb: $noise()\n');
        all([['ben', '|3|', ''], ANN_UNDOES]);
        expect(sim.docText()).toBe(MIX);
    });

    it('redoes a move past an option that they keep from being deleted', async () => {
        await begin(OPTIONS);
        all([['ann', '|, sync: 2|', '']]);
        sim.peer('ann').undo.stopCapturing();
        all([
            ['ann', 'shape: 3||', ', fm: 1'],
            ['ann', '|fm: 1, |', ''],
            ANN_UNDOES,
            ANN_UNDOES,
            ['ben', 'sync: |2|', '7'],
            ANN_REDOES,
        ]);
        expect(sim.docText()).toBe(
            "a: $saw('c2', { sync: 7, shape: 3, fm: 1 })\n",
        );
    });

    it.each<[string, readonly Edit[], string]>([
        [
            'an option',
            [['ben', '1||', ', { k: 5 }']],
            'a: $sine(4, { k: 5 })\n',
        ],
        ['a method', [['ben', '1)||', '.amp(2)']], 'a: $sine(4).amp(2)\n'],
        [
            'a module around it',
            [
                ['ben', '1||', ')'],
                ['ben', '||1', '$abs('],
            ],
            'a: $sine($abs(4))\n',
        ],
    ])('redoes a value beside which they wrote %s', async (__, edits, text) => {
        await begin('a: $sine(1)\n');
        all([['ann', '|1|', '4'], ANN_UNDOES, ...edits, ANN_REDOES]);
        expect(sim.docText()).toBe(text);
    });
});
