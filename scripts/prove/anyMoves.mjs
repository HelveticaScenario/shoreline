// Moves of options with anything in or beside them, for compareKernels.mjs: more
// kinds than randomMoves.mjs has, of which only some are accepted.

const OPTIONS = [
    'a: 1',
    'a: 2, b: 3',
    "b: 'x, y'",
    'c: f(2, 3)',
    'd: { e: 4 }',
    "'g': `$${5}`",
    'h : 1 // n\n',
    '// k\n',
    '/* , */',
    'i: 4 / 2',
    'j: /[/,]/',
    'k: 5.',
    "l: typeof /'/",
    'm: 1 // n',
];
/** How many of those can be beside any other. */
const PLAIN = 5;
const GAPS = [', ', ',', ',\n', ' ', '', '\n', ',,', ' , '];
const BEFORE = ['f({', '[', '[1,', 'f({ k: 1,', "s(/'/, {", 'f(i++ / 2, {'];
const AFTER = ['})', ']', ', z: 1 })', ' , 3]', ' }) y'];
/** What others write, with half of a character that takes two. */
const TEXTS = [
    '7',
    '',
    ' ',
    ', ',
    "'",
    '//',
    '\ud83d',
    'n: 6, ',
    ', m: 6',
    '\n',
    ')',
];
/** What leaves most code whole. */
const PLAIN_TEXTS = ['7', '8', ' '];

/** `all` in any order. */
const shuffled = (all, { below }) =>
    all.reduce(
        (some, each) => some.toSpliced(below(some.length + 1), 0, each),
        [],
    );

/** Up to `most` edits to some code that starts at 0. */
function editsTo(code, most, { below, pick }, owners, texts = TEXTS) {
    let at = 0;
    return Array.from({ length: below(most + 1) }, () => {
        const from = at + below(code.length - at + 1);
        at = from + (below(3) > 0 ? 0 : below(code.length - from + 1));
        return { from, owner: pick(owners), text: pick(texts), to: at };
    });
}

const shifted = (cs, by) =>
    cs.map((change) => ({
        ...change,
        from: change.from + by,
        to: change.to + by,
    }));

/** Pieces of code one after the other from `at`, with the edits to each. */
function laid(pieces, at) {
    let code = '';
    const tiles = pieces.map((piece) => {
        const from = at + code.length;
        code += piece.code;
        const cs = shifted(piece.cs, from);
        return { cs, from, piece, to: from + piece.code.length };
    });
    return { code, tiles };
}

/** `items` with commas or space between them, and now and then around them. */
function spaced(items, random, owners) {
    const { below, pick } = random;
    const gap = (codes) => {
        const code = pick(codes);
        const most = below(4) > 0 ? 0 : 1;
        return { code, cs: editsTo(code, most, random, owners) };
    };
    const around = () => (below(3) > 0 ? [] : [gap(['', ' ', '\n', ','])]);
    const between = () => gap(below(5) > 0 ? GAPS.slice(0, 3) : GAPS);
    return [
        ...around(),
        ...items.flatMap((item, i) => (i > 0 ? [between(), item] : [item])),
        ...around(),
    ];
}

const only = (tiles, piece, cs) =>
    tiles.map((tile) => ({
        ...tile,
        cs: tile.piece === piece ? shifted(cs, tile.from) : [],
    }));

const changesIn = (tiles) => tiles.flatMap(({ cs }) => cs);

/** A state and a move of some options in it, where what is not others' is `author`'s. */
export function anyMove(random, read, owners) {
    const { below, pick } = random;
    const author = pick(owners.slice(1));
    // Now and then, some of what is others' is not.
    const others = owners.filter((owner) => owner !== author || !below(4));
    // Often, plain options with more edits in them, as few others are accepted.
    const isPlain = below(3) === 0;
    const items = Array.from({ length: below(4) }, () => {
        const code = isPlain ? OPTIONS[below(PLAIN)] : pick(OPTIONS);
        const most = isPlain ? 3 : pick([0, 0, 1, 2]);
        const texts = isPlain ? PLAIN_TEXTS : TEXTS;
        return { code, cs: editsTo(code, most, random, others, texts) };
    });
    const [before, after] = isPlain
        ? [BEFORE[0], AFTER[0]]
        : [pick(BEFORE), pick(AFTER)];
    const a = before.length;
    const was = laid(spaced(items, random, others), a);
    const turned = shuffled(items, random).map((item) =>
        below(4) > 0 || item.cs.length > 0
            ? item
            : { ...item, code: item.code.trimEnd() },
    );
    const now = laid(spaced(turned, random, others), a);
    const [playing, next] = [was, now].map(({ code }) => before + code + after);
    const [b, end] = [a + was.code.length, a + now.code.length];
    const beside = (code) =>
        editsTo(code, below(3) > 0 ? 0 : 1, random, others);
    const [left, right] = [beside(before), beside(after)];
    const isGivenLeft = below(4) === 0;
    const [inWas, inNow] = [was, now].map(({ tiles }) => changesIn(tiles));
    const given = inWas.filter(() => below(isPlain ? 2 : 4) === 0);
    const held = inWas.filter((change) => !given.includes(change));
    // The text is the same, as `author` writes what makes it so on either side.
    const own = (from, to, text) => ({ from, owner: author, text, to });
    const [old, mid] = [read(playing, held, a, b), read(next, inNow, a, end)];
    const isNothing = held.length + inNow.length === 0 && mid === old;
    const mine = held.length > 0 ? [own(a, a, mid)] : [own(a, b, mid)];
    const last = inNow.length > 0 ? own(end, end, old) : own(a, end, mid + old);
    const anywhere = () => {
        const from = below(playing.length + 1);
        const text = pick(TEXTS);
        return { from, owner: pick(owners), text, to: from + below(3) };
    };
    const carried = [0, 1]
        .filter(() => items.length > 0 && below(3) === 0)
        .map(() => {
            const item = pick(items);
            const cs = editsTo(item.code, 1, random, others);
            return {
                now: only(now.tiles, item, cs),
                was: only(was.tiles, item, cs),
            };
        });
    const taken = [
        ...(isGivenLeft ? left : []),
        ...given,
        ...(below(6) > 0 ? [] : given),
        ...carried.flatMap((each) => changesIn(each.was)),
        ...Array.from({ length: below(3) }, anywhere),
    ];
    return {
        author,
        given,
        move: {
            a: a + (below(12) > 0 ? 0 : 1),
            b,
            carried,
            left,
            now: now.tiles,
            playing: next,
            right: shifted(right, b),
            was: was.tiles,
        },
        state: {
            changes: [
                ...(isGivenLeft
                    ? left.map((change) => ({ ...change, owner: author }))
                    : left),
                ...(isNothing ? [] : mine),
                ...held,
                ...shifted(right, b),
            ],
            playing,
            taken: shuffled(taken, random),
        },
        told: [
            ...left,
            ...inNow,
            ...(held.length > 0 ? [last] : []),
            ...shifted(right, end),
        ],
    };
}

/** What a move has that few have by chance, each of which has to come up. */
export function kindsOf({ author, given, move, state }) {
    const { a, b, carried, left, now, playing, right, was } = move;
    const { changes, taken } = state;
    const isGap = ({ piece }) => /^[\s,]*$/.test(piece.code);
    const ownersIn = ({ cs }) => new Set(cs.map(({ owner }) => owner)).size;
    return {
        'a change to a gap': now.some((tile) => isGap(tile) && tile.cs.length),
        'a mover with no edit': changes.every(({ owner }) => owner !== author),
        'an edit on the left': left.length > 0,
        'an edit on the right': right.length > 0,
        'an edit remembered after it': taken.some(({ from }) => from > b),
        'an edit remembered before it': taken.some(({ to }) => to < a),
        'an edit remembered twice': new Set(taken).size < taken.length,
        'code of another length': playing.length !== state.playing.length,
        'nothing that moves': was.length === 0,
        'several edits given back': given.length > 1,
        'several that go with it': carried.length > 1,
        'two changes to an option': now.some(({ cs }) => cs.length > 1),
        'two people in an option': now.some((tile) => ownersIn(tile) > 1),
    };
}

/** An edit that `author` holds and someone wrote, who is given it back, or nearly so. */
export function anyGiveBack(random, owners) {
    const { below, pick } = random;
    const [author, owner] = shuffled(owners, random);
    const before = pick(BEFORE);
    const playing = `${before}a: 1, b: 2${pick(AFTER)}`;
    const text = pick(['7', 'c: 3, ', ' a: 4', 'g(8, 9)', ' ']);
    const [start, end] = pick([
        [3, 4],
        [0, 0],
        [0, 6],
        [3, 10],
        [below(5), 5 + below(5)],
    ]);
    const [from, to] = [before.length + start, before.length + end];
    const change = { from, owner, text, to };
    const isTwice = from === to && below(3) === 0;
    const more = pick(['', ', ', ', x: 5']);
    const written = pick([
        change,
        { ...change, text: pick([` ${text}`, `${text},`]) },
        { ...change, from: 0, text: `, { a: ${text}, k: 6 }`, to: 0 },
        { ...change, from: 0, to: 0 },
    ]);
    const all = (isTwice ? text : '') + text + more;
    return {
        author,
        state: {
            changes: [{ from, owner: author, text: all, to }],
            playing,
            taken: below(2) > 0 ? [written, written] : [written],
        },
        told: [
            change,
            ...(isTwice ? [change] : []),
            { from: to, owner: author, text: more, to },
        ],
    };
}
