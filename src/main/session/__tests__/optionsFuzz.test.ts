import { readPatchTree, walkAst } from '@shoreline/lang';
import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const PEERS = ['ana', 'ben', 'cy'] as const;
type Peer = (typeof PEERS)[number];
const KEYS = ['fm', 'fmMode', 'gate', 'phase', 'pw', 'shape', 'sync'];

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 150);
const SEED = Number(process.env.SHORELINE_FUZZ_SEED ?? 20261226);
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** An option of the module: what it plays as, what it reads as, and who holds it. */
interface Entry {
    played: string | null;
    live: string | null;
    holder: Peer | null;
    /** Who took out the one that plays, if they wrote another in its place. */
    goneBy?: Peer | null;
    /** Who held it with this value before others moved it, and where it was. */
    before?: readonly Before[];
}

interface Before {
    readonly peer: Peer;
    /** The options right before and after it. */
    readonly beside: readonly (string | undefined)[];
}

/** What someone did that they can still undo. */
interface Step {
    readonly peer: Peer;
    readonly was: ReadonlyMap<string, Entry>;
    readonly is: ReadonlyMap<string, Entry>;
}

const pick = fc.nat({ max: 11 });
const anyEdit = fc.record({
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

/** The options in a patch, as text by name. */
function optionsIn(source: string): Record<string, string> {
    const found: Record<string, string> = {};
    const { parsed } = readPatchTree(source);
    expect(parsed.broken, source).toEqual([]);
    walkAst(parsed.program, (node) => {
        if (node.type === 'Property' && node.key.type === 'Identifier') {
            const { end, start } = node.value;
            found[node.key.name] = source.slice(start, end);
        }
    });
    return found;
}

class Options {
    readonly trace: string[] = [];
    private readonly entries = new Map<string, Entry>();
    private readonly steps: Step[] = [];
    private values = 10;
    private playing: string;

    constructor(private readonly sim: SessionSim) {
        this.playing = sim.docText();
        for (const [name, value] of Object.entries(optionsIn(sim.docText()))) {
            const entry = { holder: null, live: value, played: value };
            this.entries.set(name, entry);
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
            const value = String(++this.values);
            const { end, start } = this.placeOf(name);
            const from = start + name.length + 2;
            this.write(edit, from, end, value);
            this.set(peer, name, value);
        } else if (kind === 'delete') {
            this.cut(edit, name);
            this.set(peer, name, null);
        } else if (this.playing.includes('{')) {
            this.move(edit, names, name);
        }
        this.giveBack(peer);
        this.trace.push(`${peer} ${kind}: ${this.sim.docText().trim()}`);
    }

    private add(edit: Edit, names: readonly string[]): void {
        // One that someone else took out needs that done first.
        const name = KEYS.find((each) => {
            const { holder, live } = this.entries.get(each) ?? {};
            return !live && (!holder || holder === edit.peer);
        });
        if (!name) {
            return;
        }
        const text = this.sim.docText();
        const entry = `${name}: ${++this.values}`;
        const open = text.indexOf('{');
        if (open === -1) {
            const at = text.indexOf("'c2'") + 4;
            this.write(edit, at, at, `, { ${entry} }`);
        } else if (names.length === 0) {
            this.write(edit, open + 1, open + 1, ` ${entry}`);
        } else {
            this.put(edit, names, entry);
        }
        this.set(edit.peer, name, String(this.values));
    }

    /** Writes an entry beside one of `names`. */
    private put(edit: Edit, names: readonly string[], entry: string): void {
        const beside = this.placeOf(names[edit.place % names.length]);
        const at = isBefore(edit) ? beside.start : beside.end;
        this.write(edit, at, at, isBefore(edit) ? `${entry}, ` : `, ${entry}`);
    }

    /** Puts the entry `name` beside another, which makes it the peer's. */
    private move(edit: Edit, names: readonly string[], name: string): void {
        const { peer } = edit;
        const { end, start } = this.placeOf(name);
        const text = this.sim.docText().slice(start, end);
        const order = names.toSorted(
            (one, other) => this.placeOf(one).start - this.placeOf(other).start,
        );
        const near = order.at(order.indexOf(name) + (isBefore(edit) ? 1 : -1));
        const others = names.filter((each) => {
            const { holder, played } = this.entries.get(each)!;
            // What goes on from a new entry of theirs is part of that.
            const isOwn = played === null && holder === peer;
            return each !== name && each !== near && !isOwn;
        });
        if (others.length > 0) {
            const beside = this.besideOf(name);
            this.cut(edit, name);
            this.put({ ...edit, isTyped: false }, others, text);
            // Nobody can undo what they did before that.
            this.entries.forEach((entry, each) =>
                this.entries.set(each, { ...entry }),
            );
            const was = new Map(this.entries);
            const {
                before = [],
                goneBy,
                holder,
                live,
                played,
            } = was.get(name)!;
            this.entries.set(name, {
                before: holder ? [...before, { beside, peer: holder }] : before,
                goneBy,
                holder: live === played ? null : peer,
                live,
                played,
            });
            this.steps.push({ is: new Map(this.entries), peer, was });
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

    /** Has an entry that is where someone had it again be theirs. */
    private giveBack(peer: Peer): void {
        this.entries.forEach((each, name) => {
            const { before = [], holder, live } = each;
            if (holder !== peer || before.length === 0) {
                return;
            }
            const now = this.besideOf(name);
            const again = before.find(
                (one) =>
                    one.beside.some((other, i) => other === now[i]) &&
                    this.holds(one.peer, name, live),
            );
            if (again) {
                this.entries.set(name, { ...each, holder: again.peer });
            }
        });
    }

    private besideOf(name: string): (string | undefined)[] {
        const names = Object.keys(optionsIn(this.sim.docText()));
        const k = names.indexOf(name);
        return [names[k - 1], names[k + 1]];
    }

    /** Whether someone's update gives an entry a value. */
    private holds(peer: Peer, name: string, value: string | null): boolean {
        const { source } = this.sim.preview(peer);
        return optionsIn(source!)[name] === value;
    }

    private placeOf(name: string) {
        const { index, 0: entry } = new RegExp(`\\b${name}: \\d+`).exec(
            this.sim.docText(),
        )!;
        return { end: index + entry.length, start: index };
    }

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

    private set(peer: Peer, name: string, live: string | null): void {
        const was = this.entries.get(name) ?? {
            holder: null,
            live: null,
            played: null,
        };
        const isNew = was.live === null && was.played !== null;
        const is = {
            goneBy: isNew ? was.holder : was.goneBy,
            holder: live === was.played ? null : peer,
            live,
            played: was.played,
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
        // Someone else's value is there anew, so they cannot undo to before it.
        step.was.forEach((was, name) => {
            this.entries.set(name, was.holder === peer ? was : { ...was });
        });
    }

    private async update(peer: Peer): Promise<void> {
        this.playing = this.sim.preview(peer).source!;
        await this.sim.run(peer);
        this.entries.forEach((entry, name) => {
            if (entry.holder === peer) {
                this.entries.set(name, {
                    holder: null,
                    live: entry.live,
                    played: entry.live,
                });
            }
        });
        this.steps.length = 0;
    }

    /** Each performer's update has what plays with their own entries, and no others'. */
    check(): void {
        const expected = (isOwn: (entry: Entry) => boolean) =>
            Object.fromEntries(
                [...this.entries].flatMap(([name, entry]) => {
                    const value = isOwn(entry) ? entry.live : entry.played;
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
                expected(({ holder }) => holder === peer),
            );
        }
    }
}

it.each([
    ['new', "x: $saw('c2')\ny: $noise()\n"],
    ['empty', "x: $saw('c2', {})\ny: $noise()\n"],
    ['old', "x: $saw('c2', { gate: 1, pw: 2 }).lpf(3)\ny: $noise()\n"],
    ['long', "x: $saw('c2', {\n    gate: 1,\n    pw: 2,\n})\ny: $noise()\n"],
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
