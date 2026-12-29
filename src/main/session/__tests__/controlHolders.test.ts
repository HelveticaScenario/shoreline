/**
 * A control changes a value and never whose code it is in, whichever comes
 * first: the value it plays or the one it writes in the text. Everyone's update
 * then has the new value and is otherwise as it was, and nothing is left for
 * whoever moved it to play.
 */

import type { ModuleSchema } from '@modular/core';
import { createFacetParamResolver } from '@shoreline/lang';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { SharedBuffer } from '../sharedBuffers';

const resolver = createFacetParamResolver(
    schemasJson as unknown as ModuleSchema[],
);
const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 400);
const SEED = Number(process.env.SHORELINE_FUZZ_SEED ?? 20261225);
const BASS =
    "bass: $saw('c2').lpf($slider('cutoff', 800, 100, 5000)).amp(3).track({ gain: 4 })";
const PATCH = [BASS, "kick: $sine('c1').amp(2)", "hat: $noise('pink')"];

/** The controls: where each writes in some code, and what. */
const CONTROLS = {
    fader: [/(?<=^_?bass:.*gain: )[\d.]+/gm, '3.5'],
    mute: [/^(?=hat:)/gm, '_'],
    'new fader': [
        /(?<=^_?kick: (?!.*\.track\().*\S)$/gm,
        '.track({ gain: 3.5 })',
    ],
    pan: [/(?<=^_?bass:.*)\{ gain: 4 \}/gm, '{ gain: 3, pan: 0.5 }'],
    range: [/(?<='cutoff', )800, 100/g, '1200, 80'],
    slider: [/(?<='cutoff', )[\d.]+/g, '1200'],
} as const;
type Control = keyof typeof CONTROLS;

/** `source` with a control's new value everywhere it has the control. */
const turned = (source: string, control: Control) => {
    const [search, text] = CONTROLS[control];
    return source.replaceAll(search, text);
};

/** What performers type, each the first place it finds. */
const EDITS = [
    ['lpf', 'hpf'],
    ["'cutoff', 800", "'cutoff', 900"],
    ["'cutoff', 800", "'cutoff', "],
    [' 100, 5000', ' 50, 5000'],
    ["$saw('c2')", "$saw('d2')"],
    ['.amp(3)', ''],
    ['.amp(3)', '.reverb(2).amp(3)'],
    ['gain: 4', 'gain: 2'],
    ['.track({ gain: 4 })', '.track({ gain: 4, pan: 1 })'],
    ['.amp(2)', ''],
    ['.amp(2)', '.amp(2'],
    ['.amp(2)', '.amp(2).lpf(300)'],
    ["$sine('c1')", "$sine('d1')"],
    ['hat:', '_hat:'],
    ["hat: $noise('pink')", ''],
    ["$noise('pink')", "$noise('pink"],
    ['kick:', "lead: $tri('e3')\nkick:"],
] as const;

class Session {
    readonly lines = [...PATCH];
    readonly shared = new SharedBuffer('song.sl', this.playing, () => resolver);

    get playing(): string {
        return this.lines.join('\n');
    }

    type(author: string, search: string, text: string): void {
        const start = this.shared.text.indexOf(search);
        if (start !== -1) {
            this.shared.edit(
                [{ end: start + search.length, start, text }],
                author,
            );
        }
    }

    /** The new value plays. */
    play(control: Control): void {
        this.lines.forEach((line, i) => {
            this.lines[i] = turned(line, control);
        });
        this.shared.playingIs(this.playing);
    }

    /** The new value, or `value`, is written in the text. */
    write(control: Control, author: string, value?: string): void {
        const [search, text] = CONTROLS[control];
        const edits = [...this.shared.text.matchAll(search)]
            .toReversed()
            .map(({ 0: was, index: start }) => ({
                end: start + was.length,
                start,
                text: value ?? text,
            }));
        this.shared.edit(edits, author, 'control');
    }

    updateOf(author: string): string {
        const moment = this.shared.mark();
        const { changes, playing } = moment.state;
        this.shared.forget(moment);
        let update = '';
        let from = 0;
        for (const change of changes) {
            if (change.owner === author) {
                update += playing.slice(from, change.from) + change.text;
                from = change.to;
            }
        }
        return update + playing.slice(from);
    }

    owners(): Record<string, string> {
        return Object.fromEntries(this.shared.owners);
    }
}

let session: Session;
beforeEach(() => {
    session = new Session();
});

const turnSlider = () => session.write('slider', 'fred');

describe('a control moved in code that someone has not played', () => {
    it.each([
        ['a module', 'lpf', 'hpf'],
        ['a value being typed', "'cutoff', 800", "'cutoff', 8"],
    ])('leaves %s to them', (_, search, text) => {
        session.type('ana', search, text);
        const held = session.owners();
        expect(new Set(Object.values(held))).toEqual(new Set(['ana']));
        turnSlider();
        expect(session.owners()).toEqual(held);
        expect(session.updateOf('ana')).toContain("'cutoff', 1200");
        expect(session.updateOf('fred')).toBe(PATCH.join('\n'));
    });

    it.each([
        ['another param of the module', ' 100, 5000', ' 50, 5000'],
        ['a line that does not parse', '.amp(3)', '.amp(3'],
    ])('leaves %s to them, beside its own', (_, search, text) => {
        session.type('ana', search, text);
        const held = session.owners();
        const before = session.updateOf('ana');
        turnSlider();
        expect(session.owners()).toMatchObject(held);
        expect(session.updateOf('ana')).toBe(before);
        expect(session.updateOf('fred')).toBe(
            PATCH.join('\n').replace('800', '1200'),
        );
    });

    it('leaves a new track to them, with what the control adds to it', () => {
        session.type('ana', "kick: $sine('c1').amp(2)", '');
        session.type('ana', 'hat:', "kick: $tri('e3')\nhat:");
        session.type('ana', 'hat:', "lead: $tri('e3')\nhat:");
        const held = session.owners();
        const end = session.shared.text.indexOf('\nhat:');
        session.shared.edit(
            [{ end, start: end, text: '.track({ gain: 3 })' }],
            'fred',
            'control',
        );
        expect(session.owners()).toEqual(held);
        expect(session.updateOf('ana')).toContain(
            "lead: $tri('e3').track({ gain: 3 })",
        );
    });

    it('leaves each of them their part of what it writes over', () => {
        session.type('ana', ' 100, 5000', ' 50, 5000');
        session.type('ben', '5000', '6000');
        const held = session.owners();
        expect(new Set(Object.values(held))).toEqual(new Set(['ana', 'ben']));
        const start = session.shared.text.indexOf('800');
        const end = session.shared.text.indexOf('6000') + 4;
        session.shared.edit(
            [{ end, start, text: '1200, 50, 6000' }],
            'fred',
            'control',
        );
        expect(session.owners()).toMatchObject(held);
        expect(session.updateOf('ana')).toContain('800, 50, 5000');
        expect(session.updateOf('ben')).toContain('800, 100, 6000');
    });

    it('leaves them a value that it writes some of what plays in again', () => {
        const [played, typed, now] = ['c2 e4', 'c2 e', 'd2 e4'];
        const playing = `a: $saw($\`${played}\`)`;
        const shared = new SharedBuffer('song.sl', playing, () => resolver);
        const start = playing.indexOf(played);
        const over = (was: string, text: string) => [
            { end: start + was.length, start, text },
        ];
        shared.edit(over(played, typed), 'ana');
        shared.edit(over(typed, now), 'ben', 'control');
        expect(shared.text).toContain(now);
        expect([...shared.owners.values()]).toEqual(['ana']);
    });

    it('is an edit of whoever moved it where nobody holds the code', () => {
        turnSlider();
        expect(new Set(Object.values(session.owners()))).toEqual(
            new Set(['fred']),
        );
        session.write('slider', 'ana', '1300');
        expect(new Set(Object.values(session.owners()))).toEqual(
            new Set(['fred']),
        );
    });

    it('takes the code when the same value is typed', () => {
        session.type('ana', 'lpf', 'hpf');
        session.type('fred', '800', '1200');
        expect(new Set(Object.values(session.owners()))).toEqual(
            new Set(['fred']),
        );
    });
});

describe('a control that plays its value', () => {
    it.each(['value first', 'text first'] as const)(
        'reaches every update and leaves nothing to play, %s',
        async (order) => {
            await fc.assert(
                fc.asyncProperty(
                    fc.array(
                        fc.tuple(
                            fc.constantFrom('ana', 'ben'),
                            fc.constantFrom(...EDITS),
                        ),
                        { maxLength: 6 },
                    ),
                    fc.constantFrom(...(Object.keys(CONTROLS) as Control[])),
                    async (edits, control) => {
                        session = new Session();
                        for (const [author, [search, text]] of edits) {
                            session.type(author, search, text);
                        }
                        const { text } = session.shared;
                        fc.pre(turned(text, control) !== text);
                        const held = Object.keys(session.owners());
                        const before = ['ana', 'ben'].map((author) =>
                            session.updateOf(author),
                        );
                        if (order === 'value first') {
                            session.play(control);
                            session.write(control, 'fred');
                        } else {
                            session.write(control, 'fred');
                            session.play(control);
                        }
                        expect(session.shared.text).toBe(turned(text, control));
                        expect(session.updateOf('fred'), 'left to play').toBe(
                            session.playing,
                        );
                        ['ana', 'ben'].forEach((author, i) => {
                            expect(session.updateOf(author), author).toBe(
                                turned(before[i], control),
                            );
                        });
                        for (const [id, owner] of session.shared.owners) {
                            expect(held).toContain(id);
                            expect(['ana', 'ben']).toContain(owner);
                        }
                    },
                ),
                {
                    numRuns: NUM_RUNS,
                    seed: SEED,
                },
            );
        },
    );
});
