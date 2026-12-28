// Runs the app's kernel and the proved one side by side, over random states and
// steps small enough that every way changes can touch comes up often.

import BigNumber from 'bignumber.js';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { anyGiveBack, anyMove, kindsOf } from './anyMoves.mjs';
import { randomCode, randomGiveBack, randomMove } from './randomMoves.mjs';

// The app's bundler finds a module without its extension, and Node.js does not.
registerHooks({
    resolve: (name, context, next) =>
        next(/^\.\/\w+$/.test(name) ? `${name}.ts` : name, context),
});

const OWNERS = ['', 'ana', 'ben', 'cat'];
const CHARS = ['a', 'b', ',', '\n'];
const MARKS = [' ', '\t', '\r', '\n', ',', '{', '}'];
const MODULES = [
    '_dafny',
    'Texts',
    'Edits',
    'Marks',
    'Scans',
    'Stretches',
    'Reorders',
    'Session',
];

/** Random numbers that are the same for the same seed. */
function randomFrom(seed) {
    let state = seed >>> 0;
    const below = (n) => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) % n;
    };
    const pick = (all) => all[below(all.length)];
    const text = (most) =>
        Array.from({ length: below(most + 1) }, () => pick(CHARS)).join('');
    /** Whether each of some changes is picked, by where and how long it is. */
    const flags = () => {
        const bits = below(1 << 16);
        return ({ from, text: { length } }) =>
            ((bits >> ((from * 3 + length) % 16)) & 1) === 1;
    };
    return { below, flags, pick, text };
}

/** The proved kernel, with states as the app has them. */
function loadModel(source) {
    const { _dafny, Edits, Marks, Reorders, Scans, Session, Stretches, Texts } =
        new Function('require', `${source}\nreturn { ${MODULES.join(', ')} };`)(
            () => BigNumber,
        );
    const big = (n) => new BigNumber(n);
    const seqOf = (cs) =>
        _dafny.Seq.of(
            ...cs.map(({ from, owner, text, to }) =>
                Texts.Change.create_Change(big(from), big(to), text, owner),
            ),
        );
    const changeOf = (c) => ({
        from: c.dtor_from.toNumber(),
        owner: String(c.dtor_owner),
        text: String(c.dtor_text),
        to: c.dtor_to.toNumber(),
    });
    const changesOf = (cs) =>
        Array.from({ length: Number(cs.length) }, (_, i) => changeOf(cs[i]));
    const stateFor = ({ changes, playing, taken }) =>
        Texts.State.create_State(playing, seqOf(changes), seqOf(taken));
    const stateOf = (s) => ({
        changes: changesOf(s.dtor_changes),
        playing: String(s.dtor_playing),
        taken: changesOf(s.dtor_taken),
    });
    const habitsFor = ({ ceiling, floor, joins, precedes }) =>
        Edits.Habits.create_Habits(
            (c) => joins(changeOf(c)),
            (c) => precedes(changeOf(c)),
            (at) => big(floor(at.toNumber())),
            (at) => big(ceiling(at.toNumber())),
        );
    const tilesFor = (tiles) =>
        _dafny.Seq.of(
            ...tiles.map(({ cs, from, to }) =>
                Stretches.Tile.create_Tile(big(from), big(to), seqOf(cs)),
            ),
        );
    const moveFor = (state, { a, b, left, now, playing, right, was }) =>
        Reorders.Move.create_Move(
            state.playing,
            playing,
            big(a),
            big(b),
            seqOf(left),
            tilesFor(was),
            tilesFor(now),
            seqOf(right),
        );
    const next = (state, step) =>
        stateOf(Session.__default.Next(stateFor(state), step));
    const writing =
        (kind) =>
        (state, { end, start, text }, author, habits, told) =>
            next(
                state,
                Session.Step[kind](
                    big(start),
                    big(end),
                    text,
                    author,
                    habitsFor(habits),
                    stateFor(told),
                ),
            );
    return {
        plainEdit: (state, { end, start, text }, author, habits) =>
            stateOf(
                Edits.__default.PlainEdit(
                    stateFor(state),
                    big(start),
                    big(end),
                    text,
                    author,
                    habitsFor(habits),
                ),
            ),
        isUnasked: (state, change) =>
            Marks.__default.IsUnasked(stateFor(state), seqOf([change])[0]),
        marked: (state, picks, text) =>
            String(
                Marks.__default.Marked(
                    stateFor(state),
                    (c) => picks(changeOf(c)),
                    text,
                ),
            ),
        rebase: (state, [from, to], value, owner, follows) =>
            next(
                state,
                Session.Step.create_Rebase(
                    big(from),
                    big(to),
                    value,
                    owner,
                    (c) => follows(changeOf(c)),
                ),
            ),
        commit: (state, picks) =>
            next(
                state,
                Session.Step.create_Commit((c) => picks(changeOf(c))),
            ),
        rediff: (state, [i, j], [from, to], cs) =>
            next(
                state,
                Session.Step.create_Rediff(
                    big(i),
                    big(j),
                    big(from),
                    big(to),
                    seqOf(cs),
                ),
            ),
        reorder: (state, author, move, told) =>
            next(
                state,
                Session.Step.create_Reorder(
                    author,
                    moveFor(state, move),
                    _dafny.Seq.of(
                        ...move.carried.map(({ now, was }) =>
                            Stretches.Tiles.create_Tiles(
                                tilesFor(was),
                                tilesFor(now),
                            ),
                        ),
                    ),
                    seqOf(told),
                ),
            ),
        giveBack: (state, author, told) =>
            next(state, Session.Step.create_GiveBack(author, seqOf(told))),
        /** All that the scanner says of texts, one after the other. */
        scanned(texts, rest) {
            const { AreApart, AreEven, AreOptions, HasComma, IsAfter } =
                Scans.__default;
            const all = _dafny.Seq.of(...texts);
            return [
                ...texts.map((text) => AreOptions(text)),
                ...texts.map((text) => Scans.__default.IsBefore(text)),
                AreApart(all, false),
                AreEven(all, big(0), HasComma(rest)),
                IsAfter(rest),
            ];
        },
        rediffTaken: (state, cs) =>
            next(state, Session.Step.create_RediffTaken(seqOf(cs))),
        textOf: (state) => String(Texts.__default.Text(stateFor(state))),
        controlEdit: writing('create_ControlEdit'),
        edit: writing('create_Edit'),
        updateOf: (state, who) =>
            String(Texts.__default.UpdateOf(stateFor(state), who)),
    };
}

/** Another way to tell `plain`, which is not always a fair one. */
function retold(plain, taken, { below, pick }) {
    const changes = [...plain.changes];
    const k = below(changes.length + 1);
    const change = changes[k];
    if (!change) {
        return plain;
    }
    const cut = below(change.text.length + 1);
    const was = taken.find(
        ({ from, to }) => from === change.from && to === change.to,
    );
    changes.splice(
        k,
        1,
        ...pick([
            [change],
            [],
            [{ ...change, owner: pick(OWNERS) }],
            [
                { ...change, text: change.text.slice(0, cut), to: change.from },
                { ...change, text: change.text.slice(cut) },
            ],
            [was ?? change],
        ]),
    );
    return { ...plain, changes };
}

/**
 * Another way to tell some changes in a row, which does not always say the
 * same: one change for all, an addition further on, or anything.
 */
function rediffOf({ changes, playing }, read, { below, pick, text }) {
    const i = below(changes.length + 1);
    const j = i + below(3);
    const mid = changes.slice(i, j);
    const owner = below(8) > 0 ? mid[0]?.owner : pick(OWNERS);
    const at = mid[0]?.from ?? below(playing.length + 1);
    const from = Math.max(0, at - below(3));
    const to = Math.min(
        playing.length,
        Math.max(at, mid.at(-1)?.to ?? at) + below(3),
    );
    const said = read(playing, mid, from, to);
    const cut = below(said.length + 1);
    const start = from + below(to - from + 1);
    const cs = pick([
        [{ from, owner, text: said, to }],
        [
            { from, owner, text: said.slice(0, cut), to: from },
            { from, owner, text: said.slice(cut), to },
        ],
        [{ from: start, owner, text: text(3), to: start }],
        ...[from, to].map((place) => {
            const added = said.length - (to - from);
            const first = place === from ? 0 : to - from;
            return [
                {
                    from: place,
                    owner,
                    text: said.slice(first, first + Math.max(0, added)),
                    to: place,
                },
            ];
        }),
    ]).map((change) => ({ ...change, owner: change.owner ?? OWNERS[0] }));
    return [[i, j], [from, to], cs];
}

/**
 * What is remembered, some of it told further on or back, or with other space,
 * commas and braces, or beside some of those, which is not always the same.
 */
function takenRediffOf({ playing, taken }, { below, pick }) {
    return taken
        .filter(() => below(4) > 0)
        .flatMap((change) => {
            const { from, text, to } = change;
            const [on, back] = [playing[to] ?? '', playing[from - 1] ?? ''];
            const next = { ...change, from: from + 1, to: to + 1 };
            const prior = {
                ...change,
                from: Math.max(0, from - 1),
                to: Math.max(0, to - 1),
            };
            return pick([
                [change],
                [change, { ...next, text: text.slice(1) + (text && on) }],
                [
                    change,
                    { ...prior, text: (text && back) + text.slice(0, -1) },
                ],
                [change, { ...change, text: text.replace(/^[\s,{}]+/, '') }],
                [change, { ...change, text: text + pick([',', ' ', '}']) }],
                [change, { from, owner: pick(OWNERS), text: ', ', to: from }],
                below(6) > 0 ? [change] : [{ ...change, owner: pick(OWNERS) }],
            ]);
        });
}

function randomState({ below, pick, text }) {
    const playing = text(8);
    const changesOf = (count) => {
        let at = 0;
        return Array.from({ length: count }, () => {
            const from = at + below(Math.min(3, playing.length - at + 1));
            at = from + below(Math.min(3, playing.length - from + 1));
            return { from, owner: pick(OWNERS), text: text(3), to: at };
        });
    };
    // Now and then, about as many as are remembered.
    const taken = below(40) > 0 ? below(4) : 250 + below(10);
    return { changes: changesOf(below(5)), playing, taken: changesOf(taken) };
}

/** Whether both kernels do the same, and what they were run on. */
export async function compareKernels(model, folder, { seconds, seed }) {
    const load = (name) =>
        import(pathToFileURL(path.join(folder, `${name}.ts`)).href);
    const kernel = await load('changes');
    const { giveBack } = await load('giveBack');
    const { reorder } = await load('reorder');
    const scans = await load('scans');
    const proved = loadModel(model);
    const random = randomFrom(seed);
    const { below, flags, pick, text } = random;
    const counts = {
        commit: 0,
        controlEdit: 0,
        edit: 0,
        fair: 0,
        giveBack: 0,
        given: 0,
        kept: 0,
        marked: 0,
        rebase: 0,
        rediff: 0,
        rediffTaken: 0,
        reorder: 0,
        reordered: 0,
        unfair: 0,
        unkept: 0,
        unmarked: 0,
        untold: 0,
        untoldTaken: 0,
    };
    /** How many moves of each kind are accepted. */
    const kinds = {};
    const scanned = Array.from({ length: 9 }, () => [0, 0]);
    const differences = [];
    const same = (what, app, expected, input) => {
        const [one, other] = [app, expected].map((each) =>
            JSON.stringify(
                typeof each === 'string'
                    ? each
                    : [
                          each.playing,
                          ...[each.changes, each.taken].map((cs) =>
                              cs.map((c) => [c.from, c.to, c.text, c.owner]),
                          ),
                      ],
            ),
        );
        if (one !== other) {
            differences.push(
                `${what} differs on ${JSON.stringify(input)}:\n  app    ${one}\n  proved ${other}`,
            );
        }
    };
    const randomEdit = (state) => {
        const { length } = kernel.textOf(state);
        const start = below(length + 1);
        const end = start + below(Math.min(4, length - start + 1));
        const [down, up] = [below(4) - 1, below(4) - 1];
        return {
            author: pick(OWNERS),
            habits: {
                ceiling: (at) => at + up,
                floor: (at) => at - down,
                joins: flags(),
                precedes: flags(),
            },
            made: { end, start, text: text(3) },
        };
    };
    const sameScan = () => {
        const texts = Array.from({ length: 3 }, () => randomCode(random));
        const rest = randomCode(random);
        const app = [
            ...texts.map(scans.areOptions),
            ...texts.map(scans.isBefore),
            scans.areApart(texts),
            scans.areEven(texts, rest),
            scans.isAfter(rest),
        ];
        const expected = proved.scanned(texts, rest);
        same('scan', app.join(), expected.join(), [texts, rest]);
        app.forEach((is, i) => {
            scanned[i][is ? 1 : 0]++;
        });
    };
    /** `state` if a step is refused, with how many are not. */
    const taken = (kind, state, next) => {
        counts[kind] += next ? 1 : 0;
        return next ?? state;
    };
    const steps = {
        reorder() {
            const any = below(2) > 0;
            const made = (any ? anyMove : randomMove)(
                random,
                kernel.read,
                OWNERS,
            );
            const { author, move, state, told } = made;
            const args = [state, author, move, told];
            const next = reorder(...args);
            const app = taken('reordered', state, next);
            same('reorder', app, proved.reorder(...args), args);
            for (const [kind, is] of any ? Object.entries(kindsOf(made)) : []) {
                kinds[kind] = (kinds[kind] ?? 0) + (is && next ? 1 : 0);
            }
            sameScan();
            return app;
        },
        giveBack(from) {
            const { author, state, told } =
                below(2) > 0
                    ? anyGiveBack(random, OWNERS)
                    : randomGiveBack(from, random, OWNERS);
            const args = [state, author, told];
            const app = taken('given', state, giveBack(...args));
            same('giveBack', app, proved.giveBack(...args), args);
            return app;
        },
        commit(state) {
            const isPicked = flags();
            const plain = kernel.updateOf(state, isPicked);
            const at = below(plain.length + 1);
            const source =
                plain.slice(0, at) +
                pick([...MARKS, ...CHARS]) +
                plain.slice(at + below(2));
            const mended = kernel.marked(state, isPicked, source);
            same('marked', mended, proved.marked(state, isPicked, source), [
                state,
                source,
            ]);
            counts[mended === source ? 'marked' : 'unmarked']++;
            for (const change of state.changes) {
                same(
                    'unasked',
                    String(kernel.isUnasked(state, change)),
                    String(proved.isUnasked(state, change)),
                    [state, change],
                );
            }
            const app = kernel.commit(state, isPicked);
            same('commit', app, proved.commit(state, isPicked), state);
            return app;
        },
        rebase(state) {
            const { length } = state.playing;
            const from = below(length + 1);
            const to = from + below(Math.min(4, length - from + 1));
            const args = [state, [from, to], text(3), pick(OWNERS), flags()];
            const app = kernel.rebase(...args);
            same('rebase', app, proved.rebase(...args), args);
            return app;
        },
        rediffTaken(state) {
            const args = [state, takenRediffOf(state, random)];
            const app = kernel.rediffTaken(...args);
            same('rediffTaken', app, proved.rediffTaken(...args), args);
            counts.untoldTaken += app === state ? 1 : 0;
            return app;
        },
        rediff(state) {
            const args = [state, ...rediffOf(state, kernel.read, random)];
            const app = kernel.rediff(...args);
            same('rediff', app, proved.rediff(...args), args);
            counts.untold += app === state ? 1 : 0;
            return app;
        },
        controlEdit(state) {
            const { author, habits, made } = randomEdit(state);
            const input = [state, made, author];
            // Never asked for where someone holds what the control writes in.
            let told = state;
            const app = kernel.controlEdit(
                state,
                made,
                author,
                habits,
                (plain) => {
                    told = retold(plain, state.taken, random);
                    counts[
                        kernel.keepsOthers(plain, told, author)
                            ? 'kept'
                            : 'unkept'
                    ]++;
                    return told;
                },
            );
            same(
                'controlEdit',
                app,
                proved.controlEdit(state, made, author, habits, told),
                input,
            );
            return app;
        },
        edit(state) {
            const { author, habits, made } = randomEdit(state);
            const input = [state, made, author];
            let told;
            const app = kernel.edit(state, made, author, habits, (plain) => {
                same(
                    'plainEdit',
                    plain,
                    proved.plainEdit(state, made, author, habits),
                    input,
                );
                told = retold(plain, state.taken, random);
                counts[
                    kernel.isFair(state, made, author, plain, told)
                        ? 'fair'
                        : 'unfair'
                ]++;
                return told;
            });
            same(
                'edit',
                app,
                proved.edit(state, made, author, habits, told),
                input,
            );
            return app;
        },
    };
    const until = Date.now() + seconds * 1000;
    let state = randomState(random);
    while (Date.now() < until && differences.length === 0) {
        same('text', kernel.textOf(state), proved.textOf(state), state);
        for (const who of OWNERS) {
            same(
                'update',
                kernel.updateOf(state, ({ owner }) => owner === who),
                proved.updateOf(state, who),
                state,
            );
        }
        const kind = pick([
            'commit',
            'rebase',
            'rediffTaken',
            'rediff',
            'controlEdit',
            'reorder',
            'giveBack',
            'edit',
            'edit',
        ]);
        counts[kind]++;
        state = steps[kind](state);
        if (
            state.changes.length > 7 ||
            state.playing.length > 14 ||
            !below(12)
        ) {
            state = randomState(random);
        }
    }
    const did = `${counts.edit} edits (${counts.unfair} told unfairly), ${counts.controlEdit} values that controls wrote, ${counts.commit} updates, ${counts.rebase} control moves, ${counts.reorder} moves of options (${counts.reorder - counts.reordered} refused), ${counts.giveBack} edits to give back (${counts.giveBack - counts.given} refused), ${counts.rediff} other ways to tell an edit (${counts.untold} refused) and ${counts.rediffTaken} to tell those remembered (${counts.untoldTaken} refused), seed ${seed}`;
    return {
        isDone:
            differences.length === 0 &&
            [
                counts.marked,
                counts.unmarked,
                counts.unfair,
                counts.kept,
                counts.unkept,
                counts.untold,
                counts.rediff - counts.untold,
                counts.untoldTaken,
                counts.rediffTaken - counts.untoldTaken,
                counts.reordered,
                counts.reorder - counts.reordered,
                counts.given,
                counts.giveBack - counts.given,
                ...scanned.flat(),
                ...Object.values(kinds),
            ].every((n) => n > 0),
        output: [
            `Compared over ${did}`,
            ...Object.entries(kinds)
                .filter(([, n]) => n === 0)
                .map(([kind]) => `No move that is accepted has ${kind}`),
            ...differences,
        ].join('\n'),
    };
}
