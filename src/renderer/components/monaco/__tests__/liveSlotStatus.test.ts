import { describe, expect, it } from 'vitest';
import { dirtyHighlights } from '../dirtyHighlights';
import {
    computeLiveBufferVisuals,
    type LiveDirtyFacetVisual,
} from '../liveSlotStatus';

describe('computeLiveBufferVisuals', () => {
    it('marks edited valid slots dirty while leaving unchanged committed slots clean', () => {
        const playing = [
            'const root = "c2"',
            'bass: $saw(root)',
            'lead: $sine("e4")',
        ].join('\n');
        const liveSource = [
            'const root = "c2"',
            'bass: $saw(root).lpf(600)',
            'lead: $sine("e4")',
            'hat: $noise()',
        ].join('\n');

        const visuals = computeLiveBufferVisuals(liveSource, {
            playing,
        });

        expect([...new Set(visuals.dirtyFacets.map((f) => f.slotId))]).toEqual([
            'track:bass',
            'track:hat',
        ]);
    });

    it('returns exact in-code dirty facet spans with distinct peer ownership', () => {
        const playing =
            'kick: $tr808.kick($`x ~ x ~`, { tone: 0.5 }).track({ gain: 4 })';
        const live =
            '_kick: $tr808.kick($`x ~ x x`, { tone: 0.85 }).track({ gain: 4 })';

        const { dirtyFacets } = computeLiveBufferVisuals(live, {
            claims: {
                'track:kick::state': {
                    peerId: 'peer-b',
                    slotId: 'track:kick::state',
                },
                'track:kick::tr808.kick.0': {
                    peerId: 'peer-a',
                    slotId: 'track:kick::tr808.kick.0',
                },
                'track:kick::tr808.kick.tone': {
                    peerId: 'peer-b',
                    slotId: 'track:kick::tr808.kick.tone',
                },
            },
            playing,
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
                { color: '#fb923c', id: 'peer-b', name: 'Sam', role: 'guest' },
            ],
            selfId: 'peer-a',
        });

        expect(
            dirtyFacets.map((f) => ({
                facetId: f.facetId,
                isSelf: f.isSelf,
                ownerName: f.ownerName,
                text: live.slice(
                    f.range.startColumn - 1,
                    f.range.endColumn - 1,
                ),
            })),
        ).toEqual([
            {
                facetId: 'track:kick::state',
                isSelf: false,
                ownerName: 'Sam',
                text: '_kick',
            },
            {
                facetId: 'track:kick::tr808.kick.0',
                isSelf: true,
                ownerName: 'you',
                text: '$`x ~ x x`',
            },
            {
                facetId: 'track:kick::tr808.kick.tone',
                isSelf: false,
                ownerName: 'Sam',
                text: '0.85',
            },
        ]);
    });

    it('marks an edit whose owner is not in the session as orphaned', () => {
        const { dirtyFacets } = computeLiveBufferVisuals("bass: $saw('d2')", {
            claims: {
                'track:bass::saw.0': {
                    peerId: 'peer-gone',
                    slotId: 'track:bass::saw.0',
                },
            },
            playing: "bass: $saw('c2')",
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
            ],
            selfId: 'peer-a',
        });
        expect(dirtyFacets).toHaveLength(1);
        expect(dirtyFacets[0]).toMatchObject({
            isOrphaned: true,
            isSelf: false,
            ownerName: null,
        });
        expect(dirtyFacets[0].message).toMatch(/performer left the session$/);
        expect(dirtyHighlights(dirtyFacets, true)).toMatchObject([
            { group: 'orphaned' },
        ]);
    });

    it('tells a slot with a syntax error apart from the dirty facets', () => {
        const playing = "good: $saw('c2')";
        const live = [
            "good: $saw('c2')",
            'bad: $saw(',
            "peerNew: $sine('e4')",
        ].join('\n');

        const { broken, dirtyFacets } = computeLiveBufferVisuals(live, {
            claims: {
                'track:peerNew': {
                    peerId: 'peer-b',
                    slotId: 'track:peerNew',
                },
            },
            playing,
            peers: [
                { color: '#38bdf8', id: 'peer-a', name: 'Alex', role: 'host' },
                { color: '#fb923c', id: 'peer-b', name: 'Sam', role: 'guest' },
            ],
            selfId: 'peer-a',
        });

        expect(dirtyFacets.map((f) => [f.slotId, f.kind, f.message])).toEqual([
            ['track:peerNew', 'added', 'New slot · Sam'],
        ]);
        expect(
            broken.map(({ end, start }) => live.slice(start, end).trim()),
        ).toEqual(['bad: $saw(']);
    });
});

describe('dirtyHighlights', () => {
    const rangeTo = (
        endColumn: number,
        endLineNumber = 1,
        startColumn = 1,
    ) => ({
        endColumn,
        endLineNumber,
        startColumn,
        startLineNumber: 1,
    });
    const facet = (
        overrides: Partial<LiveDirtyFacetVisual>,
    ): LiveDirtyFacetVisual => ({
        facetId: 'track:a::x',
        isOrphaned: false,
        isSelf: true,
        kind: 'modified',
        label: 'x',
        message: 'Unapplied x edit · you',
        ownerName: 'you',
        ownerPeerId: 'peer-a',
        playing: '800',
        range: rangeTo(10),
        slotId: 'track:a',
        statement: rangeTo(12),
        ...overrides,
    });

    const groupOf = (
        overrides: Partial<LiveDirtyFacetVisual>,
        isShared: boolean,
    ) => dirtyHighlights([facet(overrides)], isShared)[0].group;

    it('tells whose edit each facet is', () => {
        const theirs = { isSelf: false, ownerPeerId: 'peer-b' };
        const nobody = { isSelf: false, ownerPeerId: null };
        expect(groupOf({}, true)).toBe('self');
        expect(groupOf(theirs, true)).toBe('other');
        expect(groupOf({ ...theirs, isOrphaned: true }, true)).toBe('orphaned');
        expect(groupOf(nobody, true)).toBe('unclaimed');
        expect(groupOf(nobody, false)).toBe('self');
    });

    it('covers the whole facet, and says where nothing is left of it', () => {
        const [edited, removed, commentedOut] = dirtyHighlights(
            [
                facet({ range: rangeTo(13, 3) }),
                facet({
                    kind: 'removed',
                    playing: '.reverb(2)',
                    range: rangeTo(6, 1, 6),
                }),
                facet({ kind: 'removed', range: rangeTo(9, 1, 6) }),
            ],
            true,
        );
        expect(edited).toMatchObject({
            ghost: '800',
            isRemoved: false,
            range: rangeTo(13, 3),
        });
        expect(removed).toMatchObject({ ghost: '.reverb(2)', isRemoved: true });
        expect(commentedOut).toMatchObject({ ghost: null, isRemoved: false });
    });

    it('shows long code short, and all of it on hover', () => {
        const playing = '$`c e`\n  .scale("c(major)")\n  .rev()';
        const [{ ghost, hover }] = dirtyHighlights([facet({ playing })], true);
        expect(ghost).toBe('$`c e`.scale(...).rev()');
        expect(hover).toContain(`\n\`\`\`typescript\n${playing}\n\`\`\``);
    });

    it.each([
        ['.amp($perc($clock._beatTrigger))', '.amp(...)'],
        [".lpf('800hz', 2)", ".lpf('800hz', 2)"],
        [
            '.track({ gain: 4 }).scope().reverb(2)',
            '.track(...).scope().reverb(…',
        ],
        ['.say("a ) in text, and more of it")', '.say(...)'],
        ['squash: { threshold: 1, ratio: 4, mix: 2 }', 'squash: {...}'],
        ['[$saw(1), $sine(2), $tri(3), $pulse(4)]', '[...]'],
        ['$`c2 eb2 <g2 bb2> f2 ab2 c3 d3 f3`', '$`c2 eb2 <g2 bb2> f2 ab2 c3…'],
        [
            `'${'a'.repeat(25)}\u{1f469}\u200d\u{1f3a4}bcd'`,
            `'${'a'.repeat(25)}\u{1f469}\u200d\u{1f3a4}…`,
        ],
    ])('shortens %s to %s', (playing, expected) => {
        expect(dirtyHighlights([facet({ playing })], true)[0].ghost).toBe(
            expected,
        );
    });
});

describe('what plays until an edit is applied', () => {
    const playingIn = (before: string, live: string) =>
        computeLiveBufferVisuals(live, {
            playing: before,
        }).dirtyFacets.map(({ playing }) => playing);

    it.each([
        ["a: $saw('c2')", "a: $saw('d2')", ["'c2'"]],
        ['a: $saw(1).lpf(800, 2)', 'a: $saw(1)', ['.lpf(800, 2)']],
        ['a: $saw(1)', 'a: $saw(1).lpf(800)', [null]],
        ['a: $saw(1).lpf(8)', 'a: $saw(1).hpf(8)', ['.lpf(8)']],
        ['a: $f(1, 2)', 'a: $f(1)', ['2']],
        ['a: $f({ b: 1, c: 2 })', 'a: $f({ b: 3 })', ['1', 'c: 2']],
        ['a: $mix([x, y, z])', 'a: $mix([x, z])', ['y']],
        ['a: $mix([x, y])', 'a: $mix([y, x])', ['[x, y]']],
        ['a: $`c e`.fast(2)', 'a: $`c g`.fast(2)', ['$`c e`']],
        ['a: 1', '_a: 1', ['a']],
        ['a$bus: x', 'a$group: x', ['$bus']],
    ])('is the code of %s that %s changes', (committed, live, expected) => {
        expect(playingIn(committed, live)).toEqual(expected);
    });

    it.each([
        ['$mix([x, y])', '$mix([x])', '$mix([x{, y}])'],
        ['$mix([x, y, z])', '$mix([x])', '$mix([x{, y}{, z}])'],
        ['$mix([x, y, z])', '$mix([x, z])', '$mix([x{, y}, z])'],
        ['$mix([x, y, z])', '$mix([z])', '$mix([{x, }{y, }z])'],
        ['$mix([x, y])', '$mix([])', '$mix([{x}{, y}])'],
        ['$f(1, 2, 3)', '$f(1)', '$f(1{, 2}{, 3})'],
        ['$f(1, 2)', '$f()', '$f({1}{, 2})'],
        ['$f({ b: 1, c: 2 })', '$f({ b: 1 })', '$f({ b: 1{, c: 2} })'],
        ['$f({ b: 1, c: 2 })', '$f({ c: 2 })', '$f({{ b: 1,} c: 2 })'],
        ['x.lpf(1).gain(2)', 'x.gain(2)', 'x{.lpf(1)}.gain(2)'],
    ])('reads as it did where it was in %s', (committed, live, expected) => {
        const source = `a: ${live}`;
        const highlights = dirtyHighlights(
            computeLiveBufferVisuals(source, {
                playing: `a: ${committed}`,
            }).dirtyFacets,
            false,
        );
        const shown = highlights.toReversed().reduce((text, h) => {
            const at = h.range.endColumn - 1;
            return `${text.slice(0, at)}{${h.ghost}}${text.slice(at)}`;
        }, source);
        expect(shown).toBe(`a: ${expected}`);
    });

    it('is the old value of a name', () => {
        const { dirtyFacets } = computeLiveBufferVisuals(
            'const n = 2\nlead: $saw(n)',
            {
                playing: 'const n = 1',
            },
        );
        expect(dirtyFacets.map(({ playing }) => playing)).toEqual(['1', null]);
    });
});
