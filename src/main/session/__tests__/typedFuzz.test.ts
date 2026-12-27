import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { NOBODY, textOf } from '../changes/changes';
import { Timeline } from '../changes/moments';
import { compose } from '../changes/needs';
import { readPatch } from '../changes/patches';
import { keysOf, paramResolver } from './writtenEdits';

const PEERS = ['ana', 'ben', 'cy'] as const;
const LAST = '\nz: $noise()\n';
const PATCHES = {
    'a list': 'a: $arp([1, 2, 3])',
    'a list on lines': 'a: $arp([\n    1,\n    2,\n    3,\n])',
    'a list with no last comma': 'a: $arp([\n    1,\n    2\n])',
    'options with comments':
        "a: $saw('c', {\n    fm: 1, // one\n    pw: 2 // two\n})",
    options: "a: $saw('c', { fm: 1, pw: 2 })",
    'options on lines': "a: $saw('c', {\n    fm: 1,\n    pw: 2,\n})",
};
const NAMES = ['fmMode', 'gate', 'phase', 'shape', 'sync', 'width', 'tune'];

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 60);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261226';
const PATH = process.env.SHORELINE_FUZZ_PATH;

const pick = fc.nat({ max: 11 });
const anyEdit = fc.record({
    form: pick,
    kind: fc.constantFrom(
        'before',
        'after',
        'after',
        'change',
        'delete',
        'comment' as const,
    ),
    peer: fc.constantFrom(...PEERS),
    pick,
});
type AnyEdit = typeof anyEdit extends fc.Arbitrary<infer E> ? E : never;

interface Entry {
    readonly start: number;
    readonly end: number;
    readonly text: string;
}

/** An entry as it plays and as it is now, and who has it otherwise than it plays. */
interface Held {
    readonly played: string | null;
    readonly now: string | null;
    readonly holder: string | null;
}

/** The entries of the first track, which each have a number of their own. */
function entriesIn(text: string): Entry[] {
    const code = text
        .slice(0, text.indexOf('\nz:'))
        .replaceAll(/\/\/.*/g, (comment) => ' '.repeat(comment.length));
    const entry = code.includes('{') ? /\b[a-zA-Z]+: \d+/g : /\b\d+\b/g;
    return Array.from(code.matchAll(entry), ({ 0: found, index }) => ({
        end: index + found.length,
        start: index,
        text: found,
    }));
}

/** Two sessions that take the same edits, and what each entry should be in them. */
class Entries {
    readonly pasted: Timeline;
    readonly typed: Timeline;
    readonly held = new Map<string, Held>();
    private count = 10;

    constructor(playing: string) {
        const state = { changes: [], playing, taken: [] };
        this.pasted = new Timeline(state, paramResolver);
        this.typed = new Timeline(state, paramResolver);
        for (const { text } of entriesIn(playing)) {
            this.held.set(text, { holder: null, now: text, played: text });
        }
    }

    get text(): string {
        return textOf(this.pasted.state);
    }

    edit({ form, kind, peer, pick: nth }: AnyEdit): void {
        const { text } = this;
        const all = entriesIn(text);
        const i = all.length > 0 ? nth % all.length : 0;
        const at: Entry | undefined = all[i];
        if (kind === 'comment') {
            this.comment(peer, at?.start ?? 0);
        } else if (
            text.includes('[') &&
            this.isChange(peer, kind, all.slice(Math.max(0, i - 1), i + 2))
        ) {
            return;
        } else if (kind === 'change' && at) {
            const now = at.text.replace(/\d+/, `${++this.count}`);
            const start = at.start + at.text.search(/\d/);
            this.write(peer, start, at.end, `${this.count}`);
            const [id, held] = this.idOf(at.text);
            this.held.set(id, { ...held, holder: peer, now });
        } else if (kind === 'delete' && at) {
            this.delete(peer, at, { form, isOnly: all.length === 1 });
        } else if (kind === 'before' || kind === 'after') {
            this.add(peer, at, { form, kind });
        }
    }

    /**
     * Whether an edit to a list makes entries that one has changed and others that
     * they have added there the same: taking one out and putting one in is a change.
     */
    private isChange(
        peer: string,
        kind: AnyEdit['kind'],
        beside: readonly Entry[],
    ): boolean {
        const isAdded = kind === 'before' || kind === 'after';
        const own = [...this.held.values()].filter(
            ({ holder }) => holder === peer,
        );
        const near = beside
            .map(({ text }) => this.idOf(text)[1])
            .filter(({ holder }) => holder === peer);
        return (
            own.some(({ now }) =>
                kind === 'delete' ? now !== null : now === null,
            ) ||
            near.some(({ played }) =>
                isAdded
                    ? played !== null
                    : kind === 'change' && played === null,
            )
        );
    }

    private idOf(text: string): [string, Held] {
        return [...this.held].find(([, { now }]) => now === text)!;
    }

    private write(author: string, start: number, end: number, text: string) {
        const edit = { end, start, text };
        this.pasted.write({ ...edit, author, kind: 'typing' });
        for (const key of keysOf(edit, true)) {
            this.typed.write({ ...key, author, kind: 'typing' });
        }
    }

    private comment(peer: string, from: number): void {
        const { text } = this;
        const end = text.indexOf('\n', from);
        const line = text.slice(text.lastIndexOf('\n', end - 1) + 1, end);
        if (/[[{]\n/.test(text) && !line.includes('//')) {
            this.write(peer, end, end, ' // hi');
        }
    }

    private add(
        peer: string,
        beside: Entry | undefined,
        { form, kind }: Pick<AnyEdit, 'form'> & { kind: 'before' | 'after' },
    ): void {
        const { text } = this;
        const taken = [...this.held.values()].flatMap(({ now, played }) =>
            [now, played].map((entry) => entry?.split(':')[0]),
        );
        const name = NAMES.find((each) => !taken.includes(each));
        if (text.includes('{') && !name) {
            return;
        }
        const value = `${++this.count}`;
        const entry = text.includes('{') ? `${name}: ${value}` : value;
        this.held.set(entry, { holder: peer, now: entry, played: null });
        const put = (at: number, added: string) =>
            this.write(peer, at, at, added);
        if (!beside) {
            put(text.search(/[[{]/) + 1, ` ${entry}`);
            return;
        }
        const { end, start } = beside;
        const after = text.slice(end);
        const isLine =
            form % 2 === 0 &&
            /\n *$/.test(text.slice(0, start)) &&
            /^[^\n]*,\s*(?:\/\/.*)?(?=\n)/.test(after);
        if (kind === 'before') {
            put(start, isLine ? `${entry},\n    ` : `${entry}, `);
        } else if (isLine) {
            put(text.indexOf('\n', end), `\n    ${entry},`);
        } else if (form % 4 === 1 && after.startsWith(', ')) {
            put(end + 2, `${entry}, `);
        } else {
            put(end, `, ${entry}`);
        }
    }

    private delete(
        peer: string,
        { end, start, text: entry }: Entry,
        { form, isOnly }: { form: number; isOnly: boolean },
    ): void {
        const { text } = this;
        const ahead = text.slice(0, start);
        const after = /^(?:, ?)?/.exec(text.slice(end))![0].length;
        const before = after > 0 ? 0 : /(?:, *)?$/.exec(ahead)![0].length;
        const isLast = /,\s*(?:\/\/.*\s*)?$/.test(ahead);
        if (after + before === 0 && (isLast || !isOnly)) {
            return;
        }
        const indent = /\n *$/.exec(ahead)?.[0].length ?? 0;
        const isLine = after > 0 && text[end + after] === '\n' && form % 6 < 5;
        this.write(peer, start - (isLine ? indent : before), end + after, '');
        const [id, held] = this.idOf(entry);
        if (held.played === null) {
            this.held.delete(id);
        } else {
            this.held.set(id, { ...held, holder: peer, now: null });
        }
    }

    /** Expects each update to hold what its performer has, and what plays. */
    check(): void {
        const order = entriesIn(this.text).map(({ text }) => text);
        for (const how of ['pasted', 'typed'] as const) {
            const { state } = this[how];
            for (const peer of PEERS) {
                const { needs, problems, source } = compose(state, peer);
                const what = `${how}: ${peer}'s update ${JSON.stringify(source)}`;
                expect({ needs, problems }, what).toEqual({
                    needs: [],
                    problems: [],
                });
                const got = entriesIn(source!).map(({ text }) => text);
                const wanted = [...this.held.values()].flatMap(
                    ({ holder, now, played }) =>
                        (holder === peer ? now : played) ?? [],
                );
                expect(got.toSorted(), what).toEqual(wanted.toSorted());
                expect(readPatch(source!).broken, what).toEqual([]);
                expect(source, what).not.toMatch(/,\s*,|[[{]\s*,/);
                const both = got.filter((text) => order.includes(text));
                expect(both, `${what}, in order`).toEqual(
                    order.filter((text) => both.includes(text)),
                );
            }
            const code = state.changes.filter(
                ({ owner, text }) => owner === NOBODY && /[^\s,{}]/.test(text),
            );
            expect(code, `${how}: code that nobody has`).toEqual([]);
        }
    }
}

describe('entries that several edit', () => {
    it.each(Object.entries(PATCHES))(
        'are the same typed as pasted, in %s',
        async (_, patch) => {
            await fc.assert(
                fc.property(
                    fc.array(anyEdit, { maxLength: 5, size: 'max' }),
                    (edits) => {
                        const entries = new Entries(patch + LAST);
                        const texts: string[] = [];
                        for (const edit of edits) {
                            entries.edit(edit);
                            const { text } = entries;
                            texts.push(`${edit.peer} ${edit.kind}: ${text}`);
                            try {
                                entries.check();
                            } catch (error) {
                                throw new Error(texts.join('\n'), {
                                    cause: error,
                                });
                            }
                        }
                    },
                ),
                {
                    numRuns: NUM_RUNS,
                    seed: SEED_ENV === 'random' ? undefined : Number(SEED_ENV),
                    ...(PATH !== undefined && {
                        endOnFailure: true,
                        path: PATH,
                    }),
                },
            );
        },
        600_000,
    );
});
