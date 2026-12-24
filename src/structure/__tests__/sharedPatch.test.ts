import { parseShoreline } from '@shoreline/lang';
import { describe, expect, it } from 'vitest';
import { SharedPatch } from '../sharedPatch';
import { keyOf } from '../syntax';
import { Random, seeds } from './random';

const BASS = "bass:   $saw('c2').lpf( 800, 2 )";
const LEAD = "lead: $sine('e4')";
const FOR = 'for (const i of [1, 2]) { $saw(i).out() }';

/** A patch that plays as `lines`, which `edits` then change one by one. */
function shared(lines: readonly string[], ...edits: [string, string][]) {
    const patch = new SharedPatch(lines, lines.join('\n'), 'start');
    for (const [author, source] of edits) {
        patch.edit(source, author);
    }
    return patch;
}

/** The lines that `author` plays, or why they cannot. */
function plays(patch: SharedPatch, author: string, withNeeds = false) {
    const { needs, problems, source } = patch.compose(author, withNeeds);
    return source === null
        ? [...problems, ...needs]
        : source.split('\n').filter((line) => line !== ';' && line !== '');
}

const text = (...lines: string[]) => lines.join('\n');

describe('an update of shared text', () => {
    it('plays what its performer wrote, as they wrote it', () => {
        const patch = shared(
            [BASS, LEAD],
            ['ana', text(BASS.replace('800', '400'), LEAD)],
            ['ben', text(BASS.replace('800', '400'), "lead: $sine( 'g4' )")],
        );
        expect(plays(patch, 'ana')).toEqual([BASS.replace('800', '400'), LEAD]);
        expect(plays(patch, 'ben')).toEqual([BASS, "lead: $sine( 'g4' )"]);
    });

    it('plays each performer their own part of one statement', () => {
        const patch = shared(
            [BASS],
            ['ana', BASS.replace('800', '400')],
            ['ben', BASS.replace('800', '400').replace('c2', 'd2')],
        );
        expect(plays(patch, 'ana')).toEqual(["bass: $saw('c2').lpf(400, 2)"]);
        expect(plays(patch, 'ben')).toEqual(["bass: $saw('d2').lpf(800, 2)"]);
    });

    it.each([
        ['a bracket left open', 'bass: $saw(', 1],
        ['a hole', 'bass: $saw(_)', 1],
        ['no code at all', 'bass: ???', 1],
    ])('is stopped by its own broken code only: %s', (_, broken, line) => {
        const patch = shared(
            [BASS, LEAD],
            ['ana', text(broken, LEAD)],
            ['ben', text(broken, "lead: $sine('g4')")],
        );
        expect(plays(patch, 'ben')).toEqual([BASS, "lead: $sine('g4')"]);
        expect(plays(patch, 'ana')).toMatchObject([{ author: 'ana', line }]);
    });

    it('waits for a const someone else has not played, or brings it in', () => {
        const patch = shared(
            [BASS],
            ['ben', text('const cut = 300', BASS)],
            ['ana', text('const cut = 300', BASS.replace('800', 'cut'))],
        );
        expect(plays(patch, 'ana')).toEqual([{ author: 'ben', what: 'cut' }]);
        const { source, tree } = patch.compose('ana', true);
        expect(source).toBe(patch.source);
        patch.edit(patch.source.replace('300', '500'), 'ben');
        patch.commit(tree!, source!.split('\n'));
        expect(plays(patch, 'ana')).toEqual([
            'const cut = 300',
            BASS.replace('800', 'cut'),
        ]);
        expect(plays(patch, 'ben')).toEqual(patch.source.split('\n'));
    });

    it('keeps code the tree has no place for as it is written', () => {
        const live = text(FOR, BASS, LEAD.replace('e4', 'g4'));
        const patch = shared([FOR, BASS, LEAD], ['ana', live]);
        patch.edit(live.replace('[1, 2]', '[1, 2, 3]'), 'ben');
        expect(plays(patch, 'ana')).toEqual([
            FOR,
            BASS,
            LEAD.replace('e4', 'g4'),
        ]);
        expect(plays(patch, 'ben')).toEqual([
            FOR.replace('2]', '2, 3]'),
            BASS,
            LEAD,
        ]);
    });

    it('waits for a function someone else has not played', () => {
        const patch = shared(
            [LEAD],
            ['ben', text('function low(x) { return x / 2 }', LEAD)],
            [
                'ana',
                text('function low(x) { return x / 2 }', 'lead: $sine(low(3))'),
            ],
        );
        expect(plays(patch, 'ana')).toEqual([
            { author: 'ben', what: 'function low(x) { return x / 2 }' },
        ]);
        expect(plays(patch, 'ana', true)).toEqual(patch.source.split('\n'));
    });

    it('declares a name it plays without the line that says `let`', () => {
        const patch = shared(
            [LEAD],
            ['ben', text('let n = 1', LEAD)],
            ['ana', text('let n = 1', 'n = 2', LEAD)],
        );
        expect(plays(patch, 'ana')).toEqual(['let n = 2', LEAD]);
    });

    it('keeps an edit that is heard at once out of every update', () => {
        const patch = shared([BASS], ['ana', BASS.replace('c2', 'd2')]);
        patch.playingIs([BASS.replace('800', '900')]);
        patch.edit(BASS.replace('c2', 'd2').replace('800', '900'), 'ben');
        expect(plays(patch, 'ben')).toEqual([BASS.replace('800', '900')]);
        expect(plays(patch, 'ana')).toEqual([patch.source]);
    });
});

describe('what is put back as it plays', () => {
    it('is an edit no more, however it was put back', () => {
        const patch = shared([BASS, LEAD], ['ana', BASS], ['ben', LEAD]);
        patch.edit(text(BASS, LEAD), 'ben');
        const played = { span: { end: 9, start: 0 }, statement: BASS };
        expect(patch.ownerOf({ live: null, played })).toBe(null);
        patch.edit(text(BASS, LEAD.replace('e4', 'g4')), 'cy');
        for (const performer of ['ana', 'ben']) {
            expect(plays(patch, performer)).toEqual([BASS, LEAD]);
        }
    });
});

it('never plays what someone else broke, however it reads', () => {
    const broken = "bass:   $saw('c2').lpf( 800, 2 (})";
    const patch = shared([BASS, LEAD], ['ben', text(broken, LEAD)]);
    expect(plays(patch, 'ana')).toEqual([BASS, LEAD]);
});

describe('whose an edit is', () => {
    const at = (source: string, part: string) => {
        const start = source.indexOf(part);
        return { end: start + part.length, start };
    };

    it('is told by where it is in the text', () => {
        const patch = shared(
            [BASS],
            ['ana', BASS.replace('800', '400')],
            ['ben', BASS.replace('800', '400').replace('c2', 'd2')],
        );
        const owner = (part: string) =>
            patch.ownerOf({ live: at(patch.source, part), played: null });
        expect(owner('400')).toBe('ana');
        expect(owner("'d2'")).toBe('ben');
        expect(owner(', 2')).toBe(null);
    });

    it('is told by where it plays when it is gone from the text', () => {
        const patch = shared(
            [BASS, LEAD],
            ['ana', text("bass:   $saw('c2')", LEAD)],
            ['ben', "bass:   $saw('c2')"],
        );
        const owner = (statement: string, part: string) =>
            patch.ownerOf({
                live: null,
                played: { span: at(statement, part), statement },
            });
        expect(owner(BASS, '.lpf( 800, 2 )')).toBe('ana');
        expect(owner(LEAD, LEAD)).toBe('ben');
    });

    it('is the last to edit a track that has not played, all of it', () => {
        const patch = shared(
            [BASS],
            ['ana', text(BASS, "lead: $sine('e4').gain(2)")],
            ['ben', text(BASS, "lead: $sine('e4').gain(3)")],
        );
        const lead = at(patch.source, "lead: $sine('e4').gain(3)");
        expect(patch.ownerOf({ live: lead, played: null })).toBe('ben');
        expect(plays(patch, 'ana')).toEqual([BASS]);
    });
});

it('reads back what it plays', () => {
    const patch = shared([BASS, LEAD], ['ana', text(LEAD, BASS, '// done')]);
    const { source } = patch.compose('ana', false);
    expect(parseShoreline(source!, { cache: false }).recovered).toBe(false);
});

describe('a patch whose code comes and goes', () => {
    const CODE = [
        "$saw('c2')",
        "$saw('e3')",
        '$saw(_)',
        "$saw('c2', 3)",
        "$saw('e3').lpf(800)",
        "$saw('e3').lpf(800, 2).amp(3)",
        '$mix([$saw(1), $sine(2)])',
        '$mix([$sine(2)])',
    ];

    it('always has the tree its text reads as', () => {
        for (const seed of seeds(40)) {
            const random = new Random(seed);
            const lines = ['bass', 'lead'].map((n) => `${n}: ${CODE[0]}`);
            const patch = shared(lines);
            const steps = [text(...lines)];
            for (let k = 0; k < 30; k += 1) {
                const author = random.pick(['ana', 'ben']);
                const name = random.pick(['bass', 'lead', 'kick']);
                const at = lines.findIndex((line) => line.startsWith(name));
                const line = `${name}: ${random.pick(CODE)}`;
                if (at < 0) {
                    lines.splice(random.below(lines.length + 1), 0, line);
                } else if (random.chance(0.5)) {
                    lines.splice(at, 1);
                } else {
                    lines[at] = line;
                }
                patch.edit(text(...lines), author);
                steps.push(`-- ${author}`, text(...lines));
                const { tree, written } = patch.now;
                expect(
                    keyOf(tree.root),
                    `seed ${seed}:\n${steps.join('\n')}`,
                ).toBe(keyOf(written.patch));
                const update = patch.compose(author, true);
                if (update.tree && random.chance(0.3)) {
                    const played = update.source!.split('\n');
                    patch.commit(update.tree, played);
                    steps.push('-- plays');
                }
            }
        }
    });
});
