import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { type TextEdit, textOf } from '../changes/changes';
import type { Tracked } from '../changes/items';
import { Timeline } from '../changes/moments';
import { compose } from '../changes/needs';
import { keysOf, paramResolver } from './writtenEdits';

const PEERS = ['ana', 'ben', 'cy'] as const;
const PATCH = [
    "a: $saw('c2').lpf(800, 1)",
    "b: $sine('e4').hpf(200)",
    "c: $pulse('g3')",
    'd: $noise()',
];
const COMMENT = '// ';

const NUM_RUNS = Number(process.env.SHORELINE_FUZZ_RUNS ?? 300);
const SEED_ENV = process.env.SHORELINE_FUZZ_SEED ?? '20261226';
const PATH = process.env.SHORELINE_FUZZ_PATH;

/** A line, whether it is still there or not. */
interface Line {
    played: string | null;
    live: string | null;
    /** Who has edited it since it last played as it is. */
    readonly editors: Set<string>;
}

const pick = fc.nat({ max: 11 });
const anyEdit = fc.record({
    kind: fc.constantFrom(
        'add line',
        'add module',
        'comment',
        'delete line',
        'delete module',
        'rename',
        'update',
        'update',
        'value',
        'value' as const,
    ),
    line: pick,
    peer: fc.constantFrom(...PEERS),
    pick,
});
type Edit = typeof anyEdit extends fc.Arbitrary<infer T> ? T : never;

/** One of the matches of `pattern` in a line, as an edit that replaces it. */
function replacing(
    line: string,
    pattern: RegExp,
    n: number,
    text: string,
): TextEdit | null {
    const all = [...line.matchAll(pattern)];
    const found = all.at(n % Math.max(all.length, 1));
    return found
        ? { end: found.index + found[0].length, start: found.index, text }
        : null;
}

class Buffer {
    readonly trace: string[] = [];
    /** Whether an update left a line that two performers edited. */
    isUnknown = false;
    private readonly timeline: Timeline;
    private lines: Line[];
    private names = 0;
    private values = 0;

    constructor(private readonly end: string) {
        this.lines = PATCH.map((line) => ({
            editors: new Set(),
            live: line,
            played: line,
        }));
        this.timeline = new Timeline(
            { changes: [], playing: PATCH.join('\n') + end, taken: [] },
            paramResolver,
        );
    }

    private get state(): Tracked {
        return this.timeline.state;
    }

    private get shown(): (Line & { live: string })[] {
        return this.lines.filter(
            (line): line is Line & { live: string } => line.live !== null,
        );
    }

    /** What an edit makes of a line, with where it is in that line. */
    private editOf({ kind, pick: n }: Edit, line: string): TextEdit | null {
        const value = String(101 + this.values++);
        const end = line.length;
        switch (kind) {
            case 'add module':
                return /\)$/.test(line)
                    ? { end, start: end, text: `.amp(${value})` }
                    : null;
            case 'comment':
                return line.startsWith(COMMENT)
                    ? { end: COMMENT.length, start: 0, text: '' }
                    : { end: 0, start: 0, text: line && COMMENT };
            case 'delete line':
                return { end, start: 0, text: '' };
            case 'delete module':
                return replacing(line, /\.[a-z]+\([^()]*\)/g, n, '');
            case 'rename':
                return replacing(
                    line,
                    /(?<=^[a-z]+)(?=:)/g,
                    0,
                    'qrstuv'[n % 6],
                );
            case 'value':
                return replacing(line, /'[^']*'|\d+(?=[,)])/g, n, value);
            default:
                return null;
        }
    }

    apply(edit: Edit): void {
        const { kind, peer, pick: n } = edit;
        const { shown } = this;
        const line = shown[edit.line % shown.length];
        const at = shown
            .slice(0, shown.indexOf(line))
            .reduce((sum, { live }) => sum + live.length + 1, 0);
        const end = at + line.live.length;
        const isLast = !this.end && line === shown.at(-1);
        this.trace.push(`${peer} ${kind}: ${line.live}`);
        if (kind === 'update') {
            this.update(peer);
        } else if (kind === 'add line') {
            const live = `${'xyzwkm'[this.names++ % 6]}${this.names}: $tri(1)`;
            const isAbove = n % 2 === 0;
            this.write(
                peer,
                isAbove
                    ? { end: at, start: at, text: `${live}\n` }
                    : { end, start: end, text: `\n${live}` },
            );
            this.lines.splice(this.lines.indexOf(line) + (isAbove ? 0 : 1), 0, {
                editors: new Set([peer]),
                live,
                played: null,
            });
        } else if (kind === 'delete line' && n % 3 > 0 && shown.length > 1) {
            // With the end of the line above, or with its own.
            const isUp = isLast || (n % 3 === 1 && at > 0);
            this.write(peer, {
                end: isUp ? end : end + 1,
                start: isUp ? at - 1 : at,
                text: '',
            });
            this.setLine(line, null, peer);
        } else {
            const made = this.editOf(edit, line.live);
            if (made && (made.start < made.end || made.text !== '')) {
                const { end: to, start: from, text } = made;
                this.write(peer, { end: at + to, start: at + from, text });
                const { live } = line;
                this.setLine(
                    line,
                    live.slice(0, from) + text + live.slice(to),
                    peer,
                );
            }
        }
        expect(textOf(this.state)).toBe(
            this.shown.map(({ live }) => live).join('\n') + this.end,
        );
    }

    private write(author: string, made: TextEdit): void {
        for (const key of keysOf(made, made.text !== '')) {
            this.timeline.write({ ...key, author, kind: 'typing' });
        }
    }

    private setLine(line: Line, live: string | null, peer: string): void {
        line.live = live;
        line.editors.add(peer);
        this.forgetGone();
    }

    private forgetGone(): void {
        this.lines = this.lines.filter(
            ({ live, played }) => live !== null || played !== null,
        );
    }

    private update(peer: string): void {
        const { needs, source } = compose(this.state, peer);
        if (needs.length > 0 || source === null) {
            return;
        }
        this.timeline.land(this.timeline.mark(), peer, false, source);
        const own = this.lines.filter(({ editors }) => editors.has(peer));
        this.isUnknown = own.some(({ editors }) => editors.size > 1);
        for (const line of own) {
            line.played = line.live;
            line.editors.clear();
        }
        this.forgetGone();
    }

    /** Each performer's update has their own lines as they are, and no others. */
    check(): void {
        for (const peer of PEERS) {
            const { needs, problems, source } = compose(this.state, peer);
            expect(problems, `${peer}'s update`).toEqual([]);
            if (needs.length > 0) {
                const isShared = this.lines.some(
                    (line) => line.editors.size > 1,
                );
                expect(isShared, `${peer}'s update asks`).toBe(true);
                continue;
            }
            // A comment can end up after the code of the line above.
            const plays = source!
                .replace(/(?<=\S)(?=\/\/ )/g, '\n')
                .split('\n');
            const rest = plays.filter((line) => line !== '');
            let shared = 0;
            for (const { editors, live, played } of this.lines) {
                if (editors.has(peer) && editors.size > 1) {
                    shared += 2;
                    continue;
                }
                const line = editors.has(peer) ? live : played;
                if (line) {
                    expect(rest, `${peer}'s update`).toContain(line);
                    rest.splice(rest.indexOf(line), 1);
                }
            }
            expect(
                rest.length,
                `more in ${peer}'s update: ${rest.join('\n')}`,
            ).toBeLessThanOrEqual(shared);
        }
    }
}

describe('lines that several performers edit at once', () => {
    it.each([
        ['ends in a line break', '\n'],
        ['does not end in a line break', ''],
    ])(
        'play as their performers left them, in a patch that %s',
        async (_, end) => {
            await fc.assert(
                fc.property(
                    fc.array(anyEdit, { maxLength: 8, size: 'max' }),
                    (edits) => {
                        const buffer = new Buffer(end);
                        for (const each of edits) {
                            buffer.apply(each);
                            if (buffer.isUnknown) {
                                return;
                            }
                            try {
                                buffer.check();
                            } catch (error) {
                                throw new Error(buffer.trace.join('\n'), {
                                    cause: error,
                                });
                            }
                        }
                    },
                ),
                {
                    numRuns: NUM_RUNS,
                    ...(PATH !== undefined && {
                        endOnFailure: true,
                        path: PATH,
                    }),
                    ...(SEED_ENV !== 'random' && { seed: Number(SEED_ENV) }),
                },
            );
        },
        600_000,
    );
});
