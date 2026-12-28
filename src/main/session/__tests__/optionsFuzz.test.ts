import { readPatchTree, type SourceSpan, walkAst } from '@shoreline/lang';
import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const PEERS = ['ana', 'ben', 'cy'] as const;
type Peer = (typeof PEERS)[number];
const KEYS = ['fm', 'fmMode', 'gate', 'phase', 'pw', 'shape', 'sync'];

/** What an option can be, around the one number in it. */
const SINGLE = [
    '#',
    '#',
    ...['fm', 'sync', 'freq'].flatMap((name) => [
        `$sine('c', { ${name}: # })`,
        `{ ${name}: # }`,
    ]),
];
/** What an option can be, around numbers that are each their own once it plays. */
const SEVERAL = [
    "$sine('c').lpf(#).hpf(#)",
    "$sine('c', { fm: #, sync: # })",
    '[#, #]',
];

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 150);
const SEED = Number(process.env.SHORELINE_FUZZ_SEED ?? 20261226);
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** An option of the module: what it plays as, what it reads as, and who holds it. */
interface Entry {
    played: string | null;
    live: string | null;
    /** Who holds each number in it, all the same unless it is `isDivided`. */
    holders: readonly (Peer | null)[];
    /** Who took out the one that plays, if they wrote another in its place. */
    goneBy?: Peer | null;
}

/** What someone did that they can still undo. */
interface Step {
    readonly peer: Peer;
    readonly was: ReadonlyMap<string, Entry>;
    readonly is: ReadonlyMap<string, Entry>;
}

const numbersIn = (value: string | null) => value?.match(/\d+/g) ?? [];
const formOf = (value: string) => value.replace(/\d+/g, '#');

/** `form` with a number at each `#`. */
const filled = (form: string, numberAt: (i: number) => string) => {
    let i = 0;
    return form.replace(/#/g, () => numberAt(i++));
};

/** Whether each number in an entry is held on its own. */
const isDivided = ({ live, played }: Pick<Entry, 'live' | 'played'>) =>
    live !== null && played !== null && formOf(live) === formOf(played);

/** What an entry reads as with only what `isOwn` has the holder of. */
function readWith(
    { holders, live, played }: Entry,
    isOwn: (holder: Peer | null) => boolean,
): string | null {
    if (live === null || !isDivided({ live, played })) {
        return isOwn(holders[0]) ? live : played;
    }
    const [news, olds] = [numbersIn(live), numbersIn(played)];
    return filled(formOf(live), (i) => (isOwn(holders[i]) ? news : olds)[i]);
}

const pick = fc.nat({ max: 11 });
const anyEdit = fc.record({
    form: fc.constantFrom(...SINGLE, ...SEVERAL),
    formAgain: fc.constantFrom(...SINGLE),
    isTyped: fc.boolean(),
    kind: fc.constantFrom(
        'add',
        'add',
        'add',
        'change',
        'delete',
        'move',
        'undo',
        'undo',
        'update' as const,
    ),
    peer: fc.constantFrom(...PEERS),
    pick,
    place: pick,
});
type Edit = typeof anyEdit extends fc.Arbitrary<infer T> ? T : never;

/** Whether an entry goes before the one that it is put beside. */
const isBefore = ({ pick: n }: Edit) => n % 2 === 0;

/** Where the options in a patch are, and their values, by name. */
function placesIn(source: string) {
    const found = new Map<string, { entry: SourceSpan; value: SourceSpan }>();
    const { parsed } = readPatchTree(source);
    expect(parsed.broken, source).toEqual([]);
    walkAst(parsed.program, (node) => {
        if (node.type === 'Property' && node.key.type === 'Identifier') {
            found.set(node.key.name, { entry: node, value: node.value });
            // The options in its value are part of it.
            return false;
        }
    });
    return found;
}

/** The options in a patch, as text by name. */
const optionsIn = (source: string): Record<string, string> =>
    Object.fromEntries(
        [...placesIn(source)].map(([name, { value }]) => [
            name,
            source.slice(value.start, value.end),
        ]),
    );

class Options {
    readonly trace: string[] = [];
    private readonly entries = new Map<string, Entry>();
    private readonly steps: Step[] = [];
    private values = 10;
    private playing: string;

    constructor(private readonly sim: SessionSim) {
        this.playing = sim.docText();
        for (const [name, value] of Object.entries(optionsIn(sim.docText()))) {
            const holders = numbersIn(value).map(() => null);
            this.entries.set(name, { holders, live: value, played: value });
        }
    }

    async apply(edit: Edit): Promise<void> {
        const { kind, peer, pick: n } = edit;
        const names = [...this.entries].flatMap(([name, { live }]) =>
            live === null ? [] : [name],
        );
        const name = names[n % names.length];
        this.sim.peer(peer).undo.stopCapturing();
        if (kind === 'add') {
            this.add(edit, names);
        } else if (kind === 'undo') {
            this.undo(peer);
        } else if (kind === 'update') {
            await this.update(peer);
        } else if (!name || ![undefined, peer].includes(this.goneByOf(name))) {
            // Taking out the one that plays was not their edit.
        } else if (kind === 'change') {
            const { value } = this.placesOf(name);
            const number = String(++this.values);
            const was = this.sim.docText().slice(value.start, value.end);
            const numbers = [...was.matchAll(/\d+/g)];
            const k = edit.place % numbers.length;
            const { 0: old, index } = numbers[k];
            const from = value.start + index;
            this.write(edit, from, from + old.length, number);
            const is = filled(formOf(was), (i) =>
                i === k ? number : numbers[i][0],
            );
            this.set(peer, name, is, k);
        } else if (kind === 'delete') {
            this.cut(edit, name);
            this.set(peer, name, null);
        } else if (this.playing.includes('{')) {
            this.move(edit, names, name);
        }
        this.trace.push(`${peer} ${kind}: ${this.sim.docText().trim()}`);
    }

    private add(edit: Edit, names: readonly string[]): void {
        // One that someone else took out needs that done first.
        const name = KEYS.find((each) => {
            const { holders, live } = this.entries.get(each) ?? {};
            return !live && (!holders?.[0] || holders[0] === edit.peer);
        });
        if (!name) {
            return;
        }
        const text = this.sim.docText();
        // What several numbers are in is only in place of the same.
        const played = this.entries.get(name)?.played ?? null;
        const again =
            numbersIn(played).length > 1 ? formOf(played!) : edit.formAgain;
        const form = played === null ? edit.form : again;
        const value = filled(form, () => String(++this.values));
        const entry = `${name}: ${value}`;
        const open = text.indexOf('{');
        if (open === -1) {
            const at = text.indexOf("'c2'") + 4;
            this.write(edit, at, at, `, { ${entry} }`);
        } else if (names.length === 0) {
            this.write(edit, open + 1, open + 1, ` ${entry}`);
        } else {
            this.put(edit, names, entry);
        }
        this.set(edit.peer, name, value);
    }

    /** Writes an entry beside one of `names`. */
    private put(edit: Edit, names: readonly string[], entry: string): void {
        const beside = this.placeOf(names[edit.place % names.length]);
        const at = isBefore(edit) ? beside.start : beside.end;
        this.write(edit, at, at, isBefore(edit) ? `${entry}, ` : `, ${entry}`);
    }

    /** Puts the entry `name` beside another. Whoever holds it does still. */
    private move(edit: Edit, names: readonly string[], name: string): void {
        const { peer } = edit;
        const { end, start } = this.placeOf(name);
        const text = this.sim.docText().slice(start, end);
        const order = names.toSorted(
            (one, other) => this.placeOf(one).start - this.placeOf(other).start,
        );
        const near = order.at(order.indexOf(name) + (isBefore(edit) ? 1 : -1));
        const others = names.filter((each) => {
            const { holders, played } = this.entries.get(each)!;
            // What goes on from a new entry of theirs is part of that.
            const isOwn = played === null && holders[0] === peer;
            return each !== name && each !== near && !isOwn;
        });
        if (others.length > 0) {
            this.cut(edit, name);
            this.put({ ...edit, isTyped: false }, others, text);
            // Nobody can undo what they did before that.
            this.entries.forEach((entry, each) =>
                this.entries.set(each, { ...entry }),
            );
            const all = new Map(this.entries);
            this.steps.push({ is: all, peer, was: all });
        }
    }

    /** Takes an entry out, with the comma after it or the one before it. */
    private cut(edit: Edit, name: string): void {
        const text = this.sim.docText();
        const { end, start } = this.placeOf(name);
        const after = /^\s*,\s*/.exec(text.slice(end))?.[0].length ?? 0;
        const before = /,\s*$/.exec(text.slice(0, start))?.[0].length ?? 0;
        this.write(edit, start - (after > 0 ? 0 : before), end + after, '');
    }

    /** Who else could hold that an entry is gone, once it is taken out. */
    private readonly goneByOf = (name: string) =>
        this.entries.get(name)?.goneBy ?? undefined;

    private readonly placesOf = (name: string) =>
        placesIn(this.sim.docText()).get(name)!;

    private readonly placeOf = (name: string) => this.placesOf(name).entry;

    private write(
        { isTyped, peer }: Edit,
        start: number,
        end: number,
        text: string,
    ): void {
        if (isTyped && text === '') {
            for (let at = end; at > start; at--) {
                this.sim.editAt(peer, at - 1, 1, '');
            }
        } else if (isTyped) {
            // The first key is typed over what is selected.
            Array.from(text).forEach((key, i) =>
                this.sim.editAt(peer, start + i, i > 0 ? 0 : end - start, key),
            );
        } else {
            this.sim.editAt(peer, start, end - start, text);
        }
    }

    /** Takes note that `peer` wrote an entry as `live`, or only number `k` of it. */
    private set(
        peer: Peer,
        name: string,
        live: string | null,
        k?: number,
    ): void {
        const was = this.entries.get(name) ?? {
            holders: [null],
            live: null,
            played: null,
        };
        const { played } = was;
        const isNew = was.live === null && played !== null;
        const isPart = k !== undefined && isDivided({ live, played });
        const holder = live === played ? null : peer;
        const is = {
            goneBy: isNew ? was.holders[0] : was.goneBy,
            holders: isPart
                ? was.holders.with(k, peer)
                : (live === null ? [null] : numbersIn(live)).map(() => holder),
            live,
            played,
        };
        this.entries.set(name, is);
        this.steps.push({
            is: new Map([[name, is]]),
            peer,
            was: new Map([[name, was]]),
        });
    }

    /** Undoes the peer's last step, if nobody has edited the same entry since. */
    private undo(peer: Peer): void {
        const at = this.steps.findLastIndex((step) => step.peer === peer);
        const step = this.steps[at];
        if (
            !step ||
            [...step.is].some(([name, is]) => this.entries.get(name) !== is)
        ) {
            return;
        }
        this.steps.splice(at, 1);
        this.sim.peer(peer).undoStep();
        // Where the entry beside it is gone by then, it can stay with whoever put
        // it back.
        const isBesideGone = this.steps
            .slice(at)
            .some(({ is }) =>
                [...is.values()].some(({ live }) => live === null),
            );
        const { source } = this.sim.preview(peer);
        const held = optionsIn(source!);
        // Someone else's value is there anew, so they cannot undo to before it.
        step.was.forEach((was, name) => {
            const isKept = (i: number) =>
                isBesideGone &&
                (isDivided(was)
                    ? numbersIn(held[name] ?? null)[i] ===
                      numbersIn(was.live)[i]
                    : held[name] === was.live);
            const isOwn = was.holders.every((holder) => holder === peer);
            const holders = was.holders.map((holder, i) =>
                holder && isKept(i) ? peer : holder,
            );
            this.entries.set(name, isOwn ? was : { ...was, holders });
        });
    }

    private async update(peer: Peer): Promise<void> {
        this.playing = this.sim.preview(peer).source!;
        await this.sim.run(peer);
        this.entries.forEach((entry, name) => {
            const { holders, live } = entry;
            if (holders.includes(peer)) {
                this.entries.set(name, {
                    holders: holders.map((holder) =>
                        holder === peer ? null : holder,
                    ),
                    live,
                    played: readWith(entry, (holder) => holder === peer),
                });
            }
        });
        this.steps.length = 0;
    }

    /** Each performer's update has what plays with their own entries, and no others'. */
    check(): void {
        const expected = (isOwn: (holder: Peer | null) => boolean) =>
            Object.fromEntries(
                [...this.entries].flatMap(([name, entry]) => {
                    const value = readWith(entry, isOwn);
                    return value === null ? [] : [[name, value]];
                }),
            );
        expect(optionsIn(this.sim.docText()), 'everyone sees').toEqual(
            expected(() => true),
        );
        for (const peer of PEERS) {
            const { needs, problems, source } = this.sim.preview(peer);
            expect({ needs, problems }, `${peer}'s update`).toEqual({
                needs: [],
                problems: [],
            });
            expect(optionsIn(source!), `${peer}'s update`).toEqual(
                expected((holder) => holder === peer),
            );
        }
    }
}

it.each([
    ['new', "x: $saw('c2')\ny: $noise()\n"],
    ['empty', "x: $saw('c2', {})\ny: $noise()\n"],
    ['old', "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)\ny: $noise()\n"],
    ['long', "x: $saw('c2', {\n    gate: 1,\n    pw: 2,\n})\ny: $noise()\n"],
    [
        'nested',
        "x: $saw('c2', { gate: { sync: 1 }, pw: $sine('c', { fm: 2 }) })\ny: $noise()\n",
    ],
    [
        'divided',
        "x: $saw('c2', { gate: $sine('c', { fm: 1, sync: 2 }), phase: [3, 4], pw: $sine('c').lpf(5).hpf(6) })\ny: $noise()\n",
    ],
])(
    'options that several performers write at once, in %s ones, are each their own',
    async (_, initialSource) => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(anyEdit, { maxLength: 8, size: 'max' }),
                async (edits) => {
                    const sim = createSessionSim({
                        guestPeerIds: PEERS.slice(1),
                        hostPeerId: PEERS[0],
                        initialSource,
                        schemas: schemasJson as unknown as ModuleSchema[],
                        undoCaptureTimeout: Number.POSITIVE_INFINITY,
                    });
                    const options = new Options(sim);
                    try {
                        await sim.run(PEERS[0]);
                        for (const each of edits) {
                            await options.apply(each);
                            options.check();
                        }
                    } catch (error) {
                        throw new Error(options.trace.join('\n'), {
                            cause: error,
                        });
                    } finally {
                        sim.dispose();
                    }
                },
            ),
            {
                numRuns: NUM_RUNS,
                seed: SEED,
                ...(PATH !== undefined && { endOnFailure: true, path: PATH }),
            },
        );
    },
    600_000,
);
