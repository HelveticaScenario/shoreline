import { describe, expect, it } from 'vitest';
import type { Change, State } from '../changes/changes';
import { giveBack } from '../changes/giveBack';
import { type Move, reorder, type Tile } from '../changes/reorder';
import { areOptions, isBefore } from '../changes/scans';

const [BEFORE, AFTER] = ["x: $saw('c2', {", '})'];

/** Code that moves, and what `owner` made of what is in it. */
type Piece = readonly [
    code: string,
    was?: string,
    text?: string,
    owner?: string,
];

/** What pieces play one after the other, and the tiles that they are. */
function laid(pieces: readonly Piece[]): { source: string; tiles: Tile[] } {
    let source = BEFORE;
    const tiles = pieces.map(([code, was, text = '', owner = 'bob']): Tile => {
        const from = source.length;
        source += code;
        const start = from + code.indexOf(was ?? '');
        const change = {
            from: start,
            owner,
            text,
            to: start + (was ?? '').length,
        };
        return {
            cs: was === undefined ? [] : [change],
            from,
            to: source.length,
        };
    });
    return { source: source + AFTER, tiles };
}

const changesIn = (tiles: readonly Tile[]): readonly Change[] =>
    tiles.flatMap(({ cs }) => cs);

const [L, R] = [[], []] as const;

/** Ann puts `was` in the order of `now`, where only she typed: all of the text is hers. */
function move(
    was: readonly Piece[],
    now: readonly Piece[],
    { carried = [], left = L, right = R }: Partial<Move> = {},
): { state: State; move: Move } {
    const [old, next] = [laid(was), laid(now)];
    const b = old.source.length - AFTER.length;
    return {
        move: {
            a: BEFORE.length,
            b,
            carried,
            left,
            now: next.tiles,
            playing: next.source,
            right,
            was: old.tiles,
        },
        state: {
            changes: changesIn(old.tiles),
            playing: old.source,
            taken: [],
        },
    };
}

/** Whether a move is taken where the text that everyone sees moves with it. */
function isTaken(was: readonly Piece[], now: readonly Piece[]): boolean {
    const made = move(was, now);
    const told = changesIn(made.move.now);
    const { a, b, playing } = made.move;
    const end = playing.length - AFTER.length;
    // Ann's own edit is the whole move, in a text where nobody holds a thing.
    const changes = [
        { from: a, owner: 'ann', text: playing.slice(a, end), to: b },
    ];
    const state = { ...made.state, changes };
    return reorder(state, 'ann', made.move, told) !== null;
}

const FM = ['fm: 1'] as const;
const GATE = ['gate: 2'] as const;
const COMMA = [', '] as const;

describe('a move of options', () => {
    it('is taken where each is whole and there is a comma between any two', () => {
        expect(isTaken([FM, COMMA, GATE], [GATE, COMMA, FM])).toBe(true);
        expect(isTaken([FM, COMMA, GATE], [GATE, [' , '], FM])).toBe(true);
        expect(isTaken([FM, COMMA, GATE], [GATE, [' '], FM])).toBe(false);
        expect(isTaken([FM, COMMA, GATE], [GATE, [',,'], FM])).toBe(false);
        expect(isTaken([FM, COMMA, GATE], [GATE, COMMA, ['fm: 3']])).toBe(
            false,
        );
        expect(isTaken([FM, COMMA, GATE], [GATE])).toBe(false);
    });

    it.each<[what: string, was: Piece[], now: Piece[]]>([
        [
            'a pattern in two',
            [['fm: /1'], [','], ['b/g'], COMMA, GATE],
            [['fm: /1'], COMMA, GATE, [','], ['b/g']],
        ],
        [
            'type arguments in two',
            [['fm: f<A'], COMMA, ['B>(1)'], COMMA, GATE],
            [['fm: f<A'], COMMA, GATE, COMMA, ['B>(1)']],
        ],
        [
            'a string in two',
            [["fm: 'a"], [','], ["b'"], COMMA, GATE],
            [["fm: 'a"], COMMA, GATE, [','], ["b'"]],
        ],
        [
            'brackets in two',
            [['fm: f(1'], COMMA, ['2)'], COMMA, GATE],
            [['fm: f(1'], COMMA, GATE, COMMA, ['2)']],
        ],
        [
            'an option from the space that it is not apart from',
            [FM, COMMA, GATE, [','], ['\u00A0']],
            [FM, [','], ['\u00A0'], [','], GATE],
        ],
        [
            'an option into a comment',
            [['fm: 1 // a\n'], COMMA, GATE],
            [GATE, COMMA, ['fm: 1 // a']],
        ],
    ])('is an edit where it would put %s', (_, was, now) => {
        expect(isTaken(was, now)).toBe(false);
    });

    const HERS: Change = { from: 15, owner: 'ann', text: 'gate: 2, ', to: 15 };

    /** Ann moves `gate` before `fm`, which Bob changed. */
    const bobs = () => {
        const FM_BY_BOB: Piece = ['fm: 1', '1', '5'];
        const made = move([FM_BY_BOB, COMMA, GATE], [GATE, COMMA, FM_BY_BOB]);
        const [change] = made.state.changes;
        const gone = { from: 20, owner: 'ann', text: '', to: 29 };
        return {
            ...made,
            state: { ...made.state, changes: [HERS, change, gone] },
            told: changesIn(made.move.now),
        };
    };

    it('leaves others what they made of the code that moved', () => {
        const { move: made, state, told } = bobs();
        expect(reorder(state, 'ann', made, told)).toEqual({
            changes: [{ from: 28, owner: 'bob', text: '5', to: 29 }],
            playing: "x: $saw('c2', {gate: 2, fm: 1})",
            taken: [],
        });
        const mine = told.map((change) => ({ ...change, owner: 'ann' }));
        expect(reorder(state, 'ann', made, mine)).toBeNull();
    });

    it.each([
        ['comments out the options', BEFORE.length, '//'],
        ['puts them in a string', BEFORE.length - 1, '`'],
        ['starts another option before them', BEFORE.length, 'pw'],
    ])('is an edit where someone’s own %s', (_, at, text) => {
        const { move: made, state, told } = bobs();
        const cat = { from: at, owner: 'cat', text, to: at };
        const by = (change: Change) =>
            reorder(
                { ...state, changes: [change, ...state.changes] },
                'ann',
                { ...made, left: [change] },
                [change, ...told],
            );
        expect(by(cat)).toBeNull();
        expect(by({ ...cat, from: 1, text: '2', to: 1 })).not.toBeNull();
    });

    it('is an edit where what follows would go on from another option', () => {
        const { move: made, state, told } = bobs();
        const cat = { from: made.b, owner: 'cat', text: '5', to: made.b };
        const next = reorder(
            { ...state, changes: [...state.changes, cat] },
            'ann',
            { ...made, right: [cat] },
            [...told, cat],
        );
        expect(next).toBeNull();
    });

    it('takes no space out of its author’s own strings', () => {
        const source = '$p([ ])';
        const own = (text: string) => ({ from: 4, owner: 'ann', text, to: 4 });
        const space = { from: 4, owner: 'bob', text: ' ', to: 4 };
        const made: Move = {
            a: 4,
            b: 4,
            carried: [],
            left: [],
            now: [{ cs: [space], from: 4, to: 4 }],
            playing: source,
            right: [],
            was: [],
        };
        const state = { changes: [own("'c e'")], playing: source, taken: [] };
        const told = [own("'c"), space, own("e'")];
        expect(reorder(state, 'ann', made, told)).toBeNull();
    });

    it('leaves its author’s own code in the order that they wrote it in', () => {
        const FM_AS_2: Piece = ['fm: 1', '1', '2'];
        const { move: made, state } = move(
            [FM_AS_2, COMMA, GATE],
            [GATE, COMMA, FM_AS_2],
        );
        const hers = (at: number): Change => ({
            from: at,
            owner: 'ann',
            text: '2',
            to: at,
        });
        const gone = { from: 20, owner: 'ann', text: '', to: 29 };
        const [was] = state.changes;
        const changes = [HERS, was, hers(20), gone];
        const [now] = changesIn(made.now);
        // The text has `fm: 22` either way, and only the first is `fm: 12` to her.
        const kept = [now, hers(29)];
        const turned = [hers(28), now];
        const by = (told: readonly Change[]) =>
            reorder({ ...state, changes }, 'ann', made, told);
        expect(by(kept)?.changes).toEqual(kept);
        expect(by(turned)).toBeNull();
    });

    it('forgets what is remembered in or right beside it, unless that goes with it', () => {
        const { move: made, state, told } = bobs();
        const add = (at: number) => ({
            from: at,
            owner: 'bob',
            text: '.amp(2)',
            to: at,
        });
        const taken = [add(2), add(20), add(29), add(31)];
        const next = reorder({ ...state, taken }, 'ann', made, told);
        expect(next?.taken).toEqual([add(2), add(31)]);
        const only = (tiles: readonly Tile[], at: number) =>
            tiles.map((tile) => ({
                ...tile,
                cs: tile.to === at && tile.from < at - 2 ? [add(at)] : [],
            }));
        const carried = [{ now: only(made.now, 29), was: only(made.was, 20) }];
        const with20 = reorder(
            { ...state, taken },
            'ann',
            { ...made, carried },
            told,
        );
        expect(with20?.taken).toEqual([add(2), add(31), add(29)]);
        expect(reorder(state, 'ann', { ...made, carried }, told)).toBeNull();
    });
});

describe('code that is given back', () => {
    const playing = "x: $saw('c2')";
    const theirs = { from: 12, owner: 'bob', text: ', { fm: 1 }', to: 12 };
    const all = { ...theirs, owner: 'ann', text: ', { fm: 1, gate: 2 }' };
    const state: State = { changes: [all], playing, taken: [theirs] };
    const parts = (text: string) => [
        { ...all, text: ', { ' },
        { ...theirs, text },
        { ...all, text: all.text.slice(4 + text.length) },
    ];

    it('is some that they wrote', () => {
        const told = parts('fm: 1');
        expect(giveBack(state, 'ann', told)).toEqual({
            ...state,
            changes: told,
            taken: [],
        });
    });

    it('is given once, and to no one but who wrote it', () => {
        const twice = { ...all, text: ', { fm: 1, fm: 1 }' };
        const [first, code] = parts('fm: 1');
        const told = [
            first,
            code,
            { ...all, text: ', ' },
            code,
            { ...all, text: ' }' },
        ];
        const of = (taken: readonly Change[]) =>
            giveBack({ ...state, changes: [twice], taken }, 'ann', told);
        expect(of([theirs])).toBeNull();
        expect(of([theirs, theirs])).not.toBeNull();
        const nobodys = parts('fm: 1').map((change) =>
            change.owner === 'bob' ? { ...change, owner: '' } : change,
        );
        const taken = [{ ...theirs, owner: '' }];
        expect(giveBack({ ...state, taken }, 'ann', nobodys)).toBeNull();
    });

    it('takes no code out that they did not', () => {
        const source = "x: $saw('c2', { fm: 1, pw: 3 })";
        const from = source.indexOf('pw');
        const hers = { from, owner: 'ann', text: 'fm: 1', to: from + 5 };
        const told = [{ ...hers, owner: 'bob' }];
        const made = { changes: [hers], playing: source, taken: [theirs] };
        expect(giveBack(made, 'ann', told)).toBeNull();
    });

    it('is no code of anyone else’s, and is still in the text', () => {
        expect(giveBack(state, 'ann', parts('fm: 1, gate: 2'))).toBeNull();
        expect(giveBack(state, 'ann', parts('fm: 1').slice(1))).toBeNull();
        expect(
            giveBack({ ...state, taken: [] }, 'ann', parts('fm: 1')),
        ).toBeNull();
    });
});

it.each([
    ['', true],
    [' , // a\n', true],
    ["'fm' : f({ a: 1 }, `${b / 2}`), ", true],
    ['fm: 1, gate: 2', true],
    ['fm: 6 / 2 / 1', true],
    ['...a', false],
    ['1', false],
    ['fm', false],
    ['fm: ', false],
    ['fm: 1 +', false],
    ['fm: 5.', true],
    ['fm: /[/,]"/g', true],
    ["fm: 'c e'.split(/ /)[0]", true],
    ['fm: typeof /a, b: c/g', true],
    ['größe: 1', true],
    ['fm: /a', false],
    ['fm: 1 /', false],
    ['fm: typeof /a', false],
    ['fm: (', false],
    ['fm: 1 // a', false],
])('%j is options or no code: %s', (text, is) => {
    expect(areOptions(text)).toBe(is);
});

it.each([
    ["const n = 'c e'.split(/ /)\nx: $saw('c', {", true],
    ["const f = () => i++ / 2 + 'a'\nx: $saw('c', {", true],
    ["const q = /[/'\"]/.test(s)\nx: $saw('c', {", true],
    ["const q = s => { return /`/.test(s) }\nx: $saw('c', {", true],
    ["const a = b / 2 / c\nx: $saw('c', { fm: 1,", true],
    ["// it's\nx: $saw('c', {", true],
    ["// x: $saw('c', {", false],
    ["const q = /'\nx: $saw('c', {", false],
    ["x: $saw('c', { fm", false],
    ["x: $saw('c', { fm: 1", false],
])('an option can come after %j: %s', (text, is) => {
    expect(isBefore(text)).toBe(is);
});
