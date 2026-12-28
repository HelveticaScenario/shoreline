// Random moves of options and random code to give back, for compareKernels.mjs:
// about half of what is proposed is right, and the rest is off by a little.

const OPTIONS = [
    'a: 1',
    "b: 'x, y'",
    'c: f(2, 3)',
    'd: { e: 4 }',
    "'g': `$${5}`",
];
const BEFORE = ['f({', 'x: f(1, {', "y: f('c', { k: 1,", 'a / 2; f({'];
const AFTER = ['})', ' })', ', z: 1 })', '\n})\n'];
const BETWEEN = [', ', ',', ',\n', ' , '];
/** What a move cannot be between, and what does not keep two options apart. */
const [BROKEN, TOGETHER] = [
    ["y: f('", 'f({ k: 1 ', ' z: 1 })', ''],
    [' ', ' /* , */ '],
];
const SCANNED = [
    ...'ab1$: ,,{}()[]\'"`/*\\\n\u2028'.split(''),
    '//',
    '/*',
    '*/',
    '${',
    'a: ',
    'typeof ',
    '++',
    '5.',
    '[',
];

/** Text that opens and closes things, and often is options. */
export const randomCode = ({ below, pick }) =>
    below(2) > 0
        ? Array.from({ length: below(7) }, () => pick(SCANNED)).join('')
        : pick(['', ' ', ', ', '\n']) +
          pick(OPTIONS) +
          pick(['', ',', ' // a\n']);

/** An option, and what someone made of it. */
function randomItem({ below, pick }, base, owners) {
    const at = base.indexOf(':') + 2;
    const owner = pick(owners);
    const change = pick([
        { from: at, text: pick(['7', 'g(8, 9)', "'z'"]), to: base.length },
        { from: 0, text: '', to: base.length },
        {
            from: base.length,
            text: pick(['0', ', h: 6', ' // n']),
            to: base.length,
        },
        { from: 0, text: 'h: 6, ', to: 0 },
    ]);
    const isGiven = below(2) > 0;
    return {
        base,
        cs: below(3) > 0 ? [{ ...change, owner }] : [],
        isCarried: !isGiven && below(4) > 0,
        isGiven,
    };
}

/** Tiles of what plays, one after the other from `at`. */
function laid(items, seps, at) {
    const tiles = [];
    let [playing, end] = ['', at];
    const put = (base, cs, item) => {
        const own = cs.map((change) => ({
            ...change,
            from: change.from + end,
            to: change.to + end,
        }));
        tiles.push({ cs: own, from: end, item, to: end + base.length });
        playing += base;
        end += base.length;
    };
    items.forEach((item, i) => {
        if (i > 0) {
            put(seps[i - 1], []);
        }
        put(item.base, item.cs, item);
    });
    return { playing, tiles };
}

/**
 * A state in which `author` moved one option past others, and that move. What
 * others changed in it is remembered, and some of it is given back.
 */
export function randomMove(random, read, owners) {
    const { below, pick } = random;
    const mostly = (all, some) => pick(below(12) > 0 ? all : some);
    const author = pick(owners);
    const others = owners.filter((owner) => owner !== author || !below(9));
    const [before, after] = [BEFORE, AFTER].map((all) => mostly(all, BROKEN));
    const some = OPTIONS.filter(() => below(3) > 0);
    const bases = some.length > 0 ? some : OPTIONS.slice(0, 1);
    const items = bases.map((base) => randomItem(random, base, others));
    const seps = bases.slice(1).map(() => mostly(BETWEEN, TOGETHER));
    const k = below(items.length);
    const to = below(items.length);
    const moved = items[k];
    const rest = items.filter((item) => item !== moved);
    const gone = Math.min(k, seps.length - 1);
    const next = moved ? rest.toSpliced(to, 0, moved) : rest;
    const nextSeps = seps
        .toSpliced(gone, 1)
        .toSpliced(to, 0, ...seps.slice(gone, gone + 1));
    const a = before.length;
    const was = laid(items, seps, a);
    const now = laid(next, nextSeps, a);
    const playing = before + was.playing + after;
    const q = before + now.playing + after;
    const b = a + was.playing.length;
    const shift = q.length - playing.length;
    const isHeld = (item) => item !== moved || item?.isGiven;
    const heldIn = ({ tiles }) =>
        tiles.map((tile) => (isHeld(tile.item) ? tile : { ...tile, cs: [] }));
    // An edit on either side, now and then one of the author's.
    const beside = (at) =>
        below(3) > 0
            ? []
            : [
                  {
                      from: at,
                      owner: pick(owners),
                      text: pick(['1', ' ', ',']),
                      to: at,
                  },
              ];
    const [left, right] = [beside(below(a + 1)), beside(playing.length)];
    const held = heldIn(now).flatMap(({ cs }) => cs);
    const isRetyped = held.length === 0 && below(3) === 0;
    const own = (from, text, end) => ({ from, owner: author, text, to: end });
    const only = (tiles) =>
        tiles.map((tile) => (tile.item === moved ? tile : { ...tile, cs: [] }));
    const isCarried = moved?.isCarried && moved.cs.length > 0;
    const isTheirs = ({ owner }) => owner !== author;
    const place = now.tiles.find(({ item }) => item && item === moved);
    const said = place
        ? read(q, isHeld(moved) ? place.cs : [], place.from, place.to)
        : '';
    const move = {
        a,
        b,
        carried: isCarried
            ? [{ now: only(now.tiles), was: only(was.tiles) }]
            : [],
        left: left.filter(isTheirs),
        now: heldIn(now),
        playing: q,
        right: right.filter(isTheirs),
        was: heldIn(was),
    };
    const told = [
        ...left,
        ...held,
        ...right.map((c) => ({ ...c, from: c.from + shift, to: c.to + shift })),
    ];
    const written = isRetyped
        ? [own(a, now.playing, b)]
        : cutAndPasted({
              moved,
              own,
              rest,
              said,
              sep: seps[gone] ?? '',
              to,
              was,
          });
    const state = {
        changes: [...left, ...written, ...right],
        playing,
        taken: [
            ...was.tiles
                .filter(({ item }) => item && item === moved)
                .flatMap(({ cs }) => cs),
            ...beside(b),
        ],
    };
    return { author, state, ...offByLittle({ move, told }, random, owners) };
}

/** What others hold, and the edits of whoever took `moved` out and wrote it elsewhere. */
function cutAndPasted({ moved, own, rest, said, sep, to, was: { tiles } }) {
    const k = tiles.findIndex(({ item }) => item && item === moved);
    const isGone = (i) =>
        i === k || i === (k + 1 < tiles.length ? k + 1 : k - 1);
    return tiles.flatMap(({ cs, from, item, to: end }, i) => {
        if (isGone(i)) {
            return [own(from, '', end)];
        }
        const isLast = to === rest.length && item && item === rest.at(-1);
        return [
            ...(item && item === rest[to] ? [own(from, said + sep, from)] : []),
            ...cs,
            ...(isLast ? [own(end, sep + said, end)] : []),
        ];
    });
}

/** The same, or with one thing in it that can make it wrong. */
function offByLittle({ move, told }, { below, pick }, owners) {
    const k = below(told.length + 1);
    const i = below(move.now.length + 1);
    const cut = (tiles) =>
        tiles.flatMap((tile, at) =>
            at === i && tile.cs.length === 0 && tile.to > tile.from
                ? [
                      { ...tile, to: tile.from + 1 },
                      { ...tile, from: tile.from + 1 },
                  ]
                : [tile],
        );
    const same = { move, told };
    return below(2) > 0
        ? same
        : pick([
              { move, told: told.toSpliced(k, 1) },
              {
                  move,
                  told: told.map((change, at) =>
                      at === k ? { ...change, owner: pick(owners) } : change,
                  ),
              },
              {
                  move: { ...move, now: cut(move.now), was: cut(move.was) },
                  told,
              },
              { move: { ...move, now: move.was }, told },
              { move: { ...move, carried: [] }, told },
              {
                  move: {
                      ...move,
                      carried: [...move.carried, ...move.carried],
                  },
                  told,
              },
              { move: { ...move, b: move.b + 1 }, told },
              { move: { ...move, left: [] }, told },
          ]);
}

/** Some code of a change, held by whoever it is remembered to be of. */
export function randomGiveBack(state, { below, pick }, owners) {
    const author = pick(owners);
    const k = state.changes.findIndex(
        ({ owner, text }) => owner === author && text !== '',
    );
    if (k < 0) {
        return { author, state, told: state.changes };
    }
    const { from, text, to } = state.changes[k];
    const start = below(text.length);
    const end = start + 1 + below(text.length - start);
    const owner = pick(owners);
    const code = text.slice(start, end);
    const around =
        below(3) > 0 ? pick(['', ' ', 'a']) + code + pick(['', ',']) : 'b';
    const middle = pick([from, to]);
    const told = state.changes.toSpliced(
        k,
        1,
        { from, owner: author, text: text.slice(0, start), to: middle },
        { from: middle, owner, text: code, to: middle },
        { from: middle, owner: author, text: text.slice(end), to },
    );
    const taken = [...state.taken, { from, owner, text: around, to }];
    return { author, state: { ...state, taken }, told };
}
