import { describe, expect, it } from 'vitest';
import {
    ANN_UNDOES,
    begin,
    BEN_REDOES,
    BEN_UNDOES,
    type Edit,
    endEach,
    makeAll,
    sim,
    type Undo,
} from './undoneSteps';

const PATCH = `a: $saw('c2').lpf(800, 1)
b: $sine('e4')
z: $noise()
`;

endEach();

const all = (steps: readonly (Edit | Undo)[], isTyped = true) =>
    makeAll(steps, isTyped);
/** Has what `who` does next be another step to undo. */
const pause = (who: string) => {
    sim.peer(who).undo.stopCapturing();
};
const add = (who: string, code: string) => {
    sim.editAt(who, sim.docText().length, 0, code);
};

describe('an edit that someone else took', () => {
    it('is its performer’s again when undone beside a line that is not finished', async () => {
        await begin(PATCH);
        all([
            ['ann', "'|e|4'", 'g'],
            ['ben', "$saw(|'c2').lpf(800, 1)|", ''],
        ]);
        pause('ben');
        const text = sim.docText();
        all([['ben', "|b: $sine('g4')|", ''], BEN_UNDOES]);
        expect(sim.docText()).toBe(text);
        expect((await sim.run('ann')).source).toBe(PATCH.replace('e4', 'g4'));
    });

    it('stays theirs if they typed the same again, whatever they edit next', async () => {
        await begin(PATCH);
        add('ann', "c: $pulse('g3')\n");
        all([
            ['host', "'|g|3'", 'a'],
            ['ben', "'|a|3'", 'g'],
        ]);
        add('ben', "d: $saw('c2')\n");
        expect(sim.claimOwners()).toEqual({
            'track:c': 'ben',
            'track:d': 'ben',
        });
    });

    it('stays theirs once they undo what they changed it to', async () => {
        await begin(PATCH);
        all([
            ['ann', "'|e|4'", 'g'],
            ['host', "'|g|4'", 'a'],
            ['ben', "'|a|4'", 'g'],
        ]);
        const owners = sim.claimOwners();
        pause('ben');
        all([['ben', "'|g|4'", 'b'], BEN_UNDOES]);
        expect(sim.docText()).toContain("$sine('g4')");
        expect(sim.claimOwners()).toEqual(owners);
        expect(Object.values(owners)).toEqual(['ben']);
    });

    it('takes the line break between two tracks with it', async () => {
        await begin(PATCH);
        add('ann', "\nc: $pulse('g3')");
        add('ann', "\nd: $saw('a3')");
        all([
            ['ben', "'|g|3'", 'c'],
            ['ben', "'|a|3'", 'd'],
        ]);
        const { source } = await sim.run('ben');
        expect(source).toBe(sim.docText());
    });
});

describe('an edit that someone else replaced, and played', () => {
    it.each<[string, Edit]>([
        ['delete the line above', ['ben', '|z: $noise()\n|', '']],
        ['add a line below', ['ben', "'e3')||", '\ny: $noise()']],
    ])(
        'is not found again in what they change it to, when they %s',
        async (_, elsewhere) => {
            await begin(PATCH);
            add('ann', "c: $pulse('e3')\n");
            all([['ben', "'|e3|'", 'c2']]);
            await sim.run('ben');
            pause('ben');
            all([['ben', "$pulse('|c2|'", 'e3'], BEN_UNDOES, BEN_REDOES]);
            const owners = { 'track:c::pulse.freq': 'ben' };
            expect(sim.claimOwners()).toEqual(owners);
            all([elsewhere]);
            expect(sim.claimOwners()).toMatchObject(owners);
        },
    );
});

describe.each([
    ['typed', true],
    ['pasted', false],
])('a deletion in more than one step, with what is %s', (_, isTyped) => {
    it.each<[what: string, steps: readonly [Edit, Edit], theirs: Edit]>([
        [
            'a module',
            [
                ['ann', "$sine(|'e4')|", ''],
                ['ann', 'b: |$sine(|', ''],
            ],
            ['ben', 'b: ||\n', "$tri('e5')"],
        ],
        [
            'a method',
            [
                ['ann', '.lpf(|800, 1)|', ''],
                ['ann', '.|lpf(|', ''],
            ],
            ['ben', "('c2').||", 'hpf(3)'],
        ],
    ])('leaves %s that they put there', async (__, [first, next], theirs) => {
        await begin(PATCH);
        all([first]);
        pause('ann');
        all([next, theirs], isTyped);
        const text = sim.docText();
        all([ANN_UNDOES]);
        expect(sim.docText()).toBe(text);
        all([ANN_UNDOES]);
        expect(sim.docText()).toBe(text);
        expect((await sim.run('ben')).source).toBe(text);
    });

    it('is undone step by step where they wrote elsewhere in the line', async () => {
        const playing = "a: $mix([$saw('c2'), 2])\n";
        await begin(playing);
        all([['ann', "$saw('c2'|)|", '']]);
        pause('ann');
        all([['ann', "|$saw('c2'|", ''], ['ben', '2||]', '3'], ANN_UNDOES]);
        expect(sim.docText()).toBe("a: $mix([$saw('c2', 23])\n");
        all([ANN_UNDOES]);
        expect(sim.docText()).toBe(playing.replace('2]', '23]'));
    });
});

describe('code that someone else deleted', () => {
    const OPTIONS = "x: $saw('c', { gate: 1, fm: 2, pw: 3 })\n";
    const playsOf = (who: string) => sim.preview(who).source;

    it('stays deleted when a performer undoes an edit of their own', async () => {
        await begin(OPTIONS);
        all([['ben', 'fm: |2|', '7'], ['ann', '|, pw: 3|', ''], BEN_UNDOES]);
        expect(sim.docText()).toBe(OPTIONS.replace(', pw: 3', ''));
        expect(sim.claimOwners()).toEqual({ 'track:x::saw.pw': 'ann' });
        expect(playsOf('ben')).toBe(OPTIONS);
    });

    it('stays deleted when a performer undoes what they had changed in it', async () => {
        await begin(OPTIONS);
        all([['ben', 'pw: |3|', '7'], ['ann', '|, pw: 7|', ''], BEN_UNDOES]);
        expect(sim.docText()).toBe(OPTIONS.replace(', pw: 3', ''));
        expect(sim.claimOwners()).toEqual({ 'track:x::saw.pw': 'ann' });
    });

    it('is nobody’s edit once a performer types it as it plays', async () => {
        await begin(OPTIONS);
        all([
            ['ann', '|, pw: 3|', ''],
            ['ben', 'fm: 2||', ', pw: 3'],
        ]);
        expect(sim.claimOwners()).toEqual({});
        expect(playsOf('ann')).toBe(OPTIONS);
    });

    it('is of whoever types it again, if it was not playing', async () => {
        await begin(OPTIONS);
        all([
            ['ann', 'pw: 3||', ', sync: 4'],
            ['ann', '|, sync: 4|', ''],
            ['ben', 'pw: 3||', ', sync: 4'],
        ]);
        expect(sim.claimOwners()).toEqual({ 'track:x::saw.sync': 'ben' });
        expect(playsOf('ann')).toBe(OPTIONS);
    });

    describe('after a performer cut it and pasted it elsewhere', () => {
        /** Ben moves `pw` to the front, cut and pasted in as many steps to undo. */
        const move = (code: string, steps: 1 | 2) => {
            all([['ben', `|, ${code}|`, '']], false);
            if (steps === 2) {
                pause('ben');
            }
            all([['ben', '{ ||gate', `${code}, `]], false);
        };

        it('comes back as nobody’s edit when they undo the cut', async () => {
            await begin(OPTIONS);
            move('pw: 3', 2);
            all([['ann', '|pw: 3, |', ''], BEN_UNDOES, BEN_UNDOES], false);
            expect(sim.docText()).toBe(OPTIONS);
            expect(sim.claimOwners()).toEqual({});
            expect(playsOf('ann')).toBe(OPTIONS);
        });

        it('stays deleted beside it when they undo both', async () => {
            await begin(OPTIONS);
            move('pw: 3', 2);
            all([['ann', '|gate: 1, |', ''], BEN_UNDOES, BEN_UNDOES], false);
            const left = OPTIONS.replace('gate: 1, ', '');
            expect(sim.docText()).toBe(left);
            expect(sim.claimOwners()).toEqual({ 'track:x::saw.gate': 'ann' });
            expect(playsOf('ann')).toBe(left);
            expect(playsOf('ben')).toBe(OPTIONS);
        });

        it('stays deleted when both are one step', async () => {
            await begin(OPTIONS);
            move('pw: 3', 1);
            all([['ann', '|pw: 3, |', ''], BEN_UNDOES], false);
            expect(sim.docText()).toBe(OPTIONS.replace(', pw: 3', ''));
            expect(sim.claimOwners()).toEqual({ 'track:x::saw.pw': 'ann' });
        });

        it('comes back as theirs, if whoever deleted it had changed it before', async () => {
            await begin(OPTIONS);
            all([['ann', 'pw: |3|', '7']]);
            pause('ann');
            move('pw: 7', 2);
            all([['ann', '|pw: 7, |', ''], BEN_UNDOES, BEN_UNDOES], false);
            const changed = OPTIONS.replace('pw: 3', 'pw: 7');
            expect(sim.docText()).toBe(changed);
            expect(sim.claimOwners()).toEqual({ 'track:x::saw.pw': 'ben' });
            expect(playsOf('ann')).toBe(OPTIONS.replace(', pw: 3', ''));
            expect(playsOf('ben')).toBe(changed);
        });
    });
});
