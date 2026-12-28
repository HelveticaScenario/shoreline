import { entriesByName, readPatchTree, walkAst } from '@shoreline/lang';
import type { ModuleSchema } from '@modular/core';
import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import schemasJson from '../../../../crates/modular/schemas.json';
import { createSessionSim, type SessionSim } from './sessionSim';

const PEERS = ['ana', 'ben', 'cy'] as const;
type Peer = (typeof PEERS)[number];

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 150);
const SEED = Number(process.env.SHORELINE_FUZZ_SEED ?? 20261228);
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** A number in the options: what it plays as, what it reads as, and who holds it. */
interface Value {
    readonly played: string;
    readonly live: string;
    readonly holder: Peer | null;
}

const pick = fc.nat({ max: 11 });
const anyEdit = fc.record({
    kind: fc.constantFrom(
        'change',
        'change',
        'change',
        'restore',
        'move',
        'move',
        'swap',
        'update' as const,
    ),
    peer: fc.constantFrom(...PEERS),
    pick,
    place: pick,
});
type Edit = typeof anyEdit extends fc.Arbitrary<infer T> ? T : never;

/** Where the outer options in a patch are, and the numbers in each, by name. */
function optionsIn(source: string) {
    const { parsed } = readPatchTree(source);
    expect(parsed.broken, source).toEqual([]);
    let found: ReturnType<typeof entriesByName> | undefined;
    walkAst(parsed.program, (node) => {
        if (node.type === 'ObjectExpression') {
            found ??= entriesByName(
                node as Parameters<typeof entriesByName>[0],
            );
            return false;
        }
    });
    return [...found!].map(([name, { end, start }]) => {
        const code = source.slice(start, end);
        const numbers = Array.from(code.matchAll(/\d+/g), (match) => ({
            start: start + match.index,
            text: match[0],
        }));
        return { code, end, name, numbers, start };
    });
}

const numbersIn = (source: string): Record<string, string[]> =>
    Object.fromEntries(
        optionsIn(source).map(({ name, numbers }) => [
            name,
            numbers.map(({ text }) => text),
        ]),
    );

class Options {
    readonly trace: string[] = [];
    private values: Record<string, Value[]>;
    private last = 10;

    constructor(private readonly sim: SessionSim) {
        this.values = Object.fromEntries(
            Object.entries(numbersIn(sim.docText())).map(([name, numbers]) => [
                name,
                numbers.map((n) => ({ holder: null, live: n, played: n })),
            ]),
        );
    }

    async apply(edit: Edit): Promise<void> {
        const { kind, peer } = edit;
        this.sim.peer(peer).undo.stopCapturing();
        if (kind === 'update') {
            await this.update(peer);
        } else if (kind === 'move') {
            this.move(edit);
        } else if (kind === 'swap') {
            this.swap(edit);
        } else {
            this.change(edit);
        }
        this.trace.push(`${peer} ${kind}: ${this.sim.docText().trim()}`);
    }

    private change({ kind, peer, pick: n, place }: Edit): void {
        const options = optionsIn(this.sim.docText());
        const { name, numbers } = options[n % options.length];
        const k = place % numbers.length;
        const { played } = this.values[name][k];
        const live = kind === 'restore' ? played : String(++this.last);
        const { start, text } = numbers[k];
        this.sim.editAt(peer, start, text.length, live);
        const holder = live === played ? null : peer;
        this.values[name][k] = { holder, live, played };
    }

    /** Cuts an option and pastes it beside another. */
    private move({ peer, pick: n, place }: Edit): void {
        const options = optionsIn(this.sim.docText());
        const from = n % options.length;
        const { code, end, name, start } = options[from];
        const isLast = from === options.length - 1;
        const first = isLast ? options[from - 1].end : start;
        const last = isLast ? end : options[from + 1].start;
        this.sim.editAt(peer, first, last - first, '');
        const others = optionsIn(this.sim.docText());
        expect(others.map((each) => each.name)).not.toContain(name);
        const beside = others[place % others.length];
        if (n % 2 === 0) {
            this.sim.editAt(peer, beside.start, 0, `${code}, `);
        } else {
            this.sim.editAt(peer, beside.end, 0, `, ${code}`);
        }
    }

    /** Writes two options beside each other the other way round, at once. */
    private swap({ peer, pick: n }: Edit): void {
        const options = optionsIn(this.sim.docText());
        const [one, other] = options.slice(n % (options.length - 1));
        this.sim.editAt(
            peer,
            one.start,
            other.end - one.start,
            `${other.code}, ${one.code}`,
        );
    }

    private async update(peer: Peer): Promise<void> {
        await this.sim.run(peer);
        this.values = this.mapped((value) =>
            value.holder === peer
                ? { ...value, holder: null, played: value.live }
                : value,
        );
    }

    private readonly mapped = <T>(to: (value: Value) => T) =>
        Object.fromEntries(
            Object.entries(this.values).map(([name, values]) => [
                name,
                values.map(to),
            ]),
        );

    /** Each performer's update has their own numbers, and no one else's. */
    check(): void {
        expect(numbersIn(this.sim.docText()), 'everyone sees').toEqual(
            this.mapped(({ live }) => live),
        );
        for (const peer of PEERS) {
            const { needs, problems, source } = this.sim.preview(peer);
            expect({ needs, problems }, `${peer}'s update`).toEqual({
                needs: [],
                problems: [],
            });
            expect(numbersIn(source!), `${peer}'s update`).toEqual(
                this.mapped(({ holder, live, played }) =>
                    holder === peer ? live : played,
                ),
            );
        }
    }
}

it.each([
    ['options', "gate: 1, pw: $sine('c', { fm: 2, sync: 3 }), sync: { fm: 4 }"],
    ['methods', "gate: 1, pw: $sine('c').lpf(2).hpf(3), fm: $noise().amp(4)"],
    ['both', "pw: $sine('c', { fm: 2, pw: 3 }).lpf(4, 5), gate: [6, 7]"],
])(
    'values with %s that several performers change stay whose each is when moved',
    async (_, options) => {
        await fc.assert(
            fc.asyncProperty(
                fc.array(anyEdit, { maxLength: 8, size: 'max' }),
                async (edits) => {
                    const sim = createSessionSim({
                        guestPeerIds: PEERS.slice(1),
                        hostPeerId: PEERS[0],
                        initialSource: `x: $saw('c', { ${options} })\ny: $noise()\n`,
                        schemas: schemasJson as unknown as ModuleSchema[],
                        undoCaptureTimeout: Number.POSITIVE_INFINITY,
                    });
                    const all = new Options(sim);
                    try {
                        await sim.run(PEERS[0]);
                        for (const each of edits) {
                            await all.apply(each);
                            all.check();
                        }
                    } catch (error) {
                        throw new Error(all.trace.join('\n'), { cause: error });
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
